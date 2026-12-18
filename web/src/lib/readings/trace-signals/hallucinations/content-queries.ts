import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { events } from "@/lib/ingest/otlp/schema";
import { ch } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { eventsById } from "@/lib/readings/trace-event-reads";
import {
  type TurnContent,
  turnContentOf,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";

/**
 * A turn's conversation for the content rules (`content-rules.ts`): the last
 * model call of the turn's trace, whose input carries the person's messages
 * and the calls with their results, and whose output carries the reply.
 * Content capture keeps a model call whole in `events.payload` (Postgres);
 * the trace a turn belongs to is read from its events (ClickHouse, ADR-0025).
 *
 * PRIVACY: bounded by one page's turns; the text is handed to the rules and
 * dropped. Nothing here stores or logs it. A turn whose trace kept no model
 * call is absent.
 */

type ContentDb = Pick<ReturnType<typeof getDb>, "select">;

const CHUNK = 500;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

export async function loadTurnContents(
  projectId: string,
  turns: ReadonlyArray<readonly [turnId: string, eventIds: readonly string[]]>,
  db: ContentDb = getDb(),
): Promise<Map<string, TurnContent>> {
  const out = new Map<string, TurnContent>();
  const eventIds = [...new Set(turns.flatMap(([, ids]) => ids))];
  if (eventIds.length === 0) return out;
  const traceOf = new Map<string, string>();
  const client = await telemetryReadClient();
  for (const ids of chunks(eventIds)) {
    const rows = await eventsById<{ id: string; traceId: string | null }>(
      client,
      projectId,
      ids,
      ch`id, trace_id AS traceId`,
    );
    for (const row of rows) if (row.traceId) traceOf.set(row.id, row.traceId);
  }
  const turnTrace = new Map<string, string>();
  for (const [turnId, ids] of turns) {
    const trace = ids.map((id) => traceOf.get(id)).find((id) => id !== undefined);
    if (trace) turnTrace.set(turnId, trace);
  }
  const byTrace = new Map<string, TurnContent>();
  for (const traces of chunks([...new Set(turnTrace.values())])) {
    const calls = await db
      .select({
        traceId: events.traceId,
        messages: sql<unknown>`${events.payload} -> 'messages'`,
        output: sql<unknown>`${events.payload} -> 'output'`,
      })
      .from(events)
      .where(
        and(
          eq(events.projectId, projectId),
          inArray(events.traceId, traces),
          sql`jsonb_typeof(${events.payload} -> 'messages') = 'array'`,
        ),
      )
      .orderBy(asc(sql`coalesce(${events.occurredAt}, ${events.receivedAt})`), asc(events.id));
    // Oldest first: the last call of a trace carries the whole turn.
    for (const call of calls) {
      if (!call.traceId) continue;
      const content = turnContentOf(call.messages, call.output);
      if (content) byTrace.set(call.traceId, content);
    }
  }
  for (const [turnId, trace] of turnTrace) {
    const content = byTrace.get(trace);
    if (content) out.set(turnId, content);
  }
  return out;
}

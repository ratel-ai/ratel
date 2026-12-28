import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { events } from "@/lib/ingest/otlp/schema";
import { traceTurnSteps, traceTurns } from "@/lib/ledger/schema";
import { ch } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { eventsById } from "@/lib/readings/trace-event-reads";
import type { TurnContent } from "@/lib/readings/trace-signals/hallucinations/content-rules";
import {
  type ModelCall,
  traceContentOf,
} from "@/lib/readings/trace-signals/hallucinations/trace-content";

/**
 * A turn's conversation for the content rules (`content-rules.ts`): the last
 * model call of the turn's trace, whose input carries the person's messages
 * and the calls with their results, and whose output carries the reply; and what the tools of its other model
 * calls returned, a helper agent's (`trace-content.ts`).
 * Content capture keeps a model call whole in `events.payload` (Postgres);
 * the trace a turn belongs to is read from its events (ClickHouse, ADR-0025).
 *
 * PRIVACY: bounded by one page's turns; the text is handed to the rules and
 * dropped. Nothing here stores or logs it. A turn whose trace kept no model
 * call is absent.
 */

type ContentDb = Pick<ReturnType<typeof getDb>, "select">;

const CHUNK = 500;
/** Traces whose conversations are in memory at once: one can be long. */
const TRACE_CHUNK = 50;

function chunks<T>(items: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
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
  const byTrace = await contentsByTrace(projectId, [...turnTrace.values()], db);
  for (const [turnId, trace] of turnTrace) {
    const content = byTrace.get(trace);
    if (content) out.set(turnId, content);
  }
  return out;
}

/** The conversation each trace's model calls carried; a trace that kept none is absent. */
async function contentsByTrace(
  projectId: string,
  traceIds: readonly string[],
  db: ContentDb,
): Promise<Map<string, TurnContent>> {
  const byTrace = new Map<string, TurnContent>();
  const at = sql`coalesce(${events.occurredAt}, ${events.receivedAt})`;
  for (const traces of chunks([...new Set(traceIds)], TRACE_CHUNK)) {
    const asked = and(
      eq(events.projectId, projectId),
      inArray(events.traceId, traces),
      sql`jsonb_typeof(${events.payload} -> 'messages') = 'array'`,
    );
    // Every call: a helper agent's tools returned things that the last call does not carry.
    const calls = await db
      .select({
        traceId: events.traceId,
        messages: sql<unknown>`${events.payload} -> 'messages'`,
        output: sql<unknown>`${events.payload} -> 'output'`,
        system: sql<unknown>`${events.payload} -> 'system'`,
      })
      .from(events)
      .where(asked)
      .orderBy(asc(at), asc(events.id));
    const ofTrace = new Map<string, ModelCall[]>();
    for (const { traceId, ...call } of calls)
      if (traceId) ofTrace.set(traceId, [...(ofTrace.get(traceId) ?? []), call]);
    for (const [traceId, modelCalls] of ofTrace) {
      const content = traceContentOf(modelCalls);
      if (content) byTrace.set(traceId, content);
    }
  }
  return byTrace;
}

/** An OTLP turn's key starts with this, then its trace id. */
const OTLP_KEY = "otlp:";

/** The turn after each of these in its conversation, by the earlier turn's id; the last one has none. */
export async function loadNextTurns(
  projectId: string,
  turnIds: readonly string[],
  db: ContentDb = getDb(),
): Promise<Map<string, { id: string; turnKey: string }>> {
  const out = new Map<string, { id: string; turnKey: string }>();
  const later = alias(traceTurns, "later");
  for (const ids of chunks([...new Set(turnIds)])) {
    const rows = await db
      .select({
        turnId: traceTurns.id,
        id: later.id,
        turnKey: later.turnKey,
      })
      .from(traceTurns)
      .innerJoin(
        later,
        and(
          eq(later.projectId, traceTurns.projectId),
          eq(later.sessionId, traceTurns.sessionId),
          sql`${later.id} = (select n.id from ${traceTurns} n where n.project_id = ${traceTurns.projectId}
            and n.session_id = ${traceTurns.sessionId} and n.started_at > ${traceTurns.startedAt}
            order by n.started_at, n.id limit 1)`,
        ),
      )
      .where(and(eq(traceTurns.projectId, projectId), inArray(traceTurns.id, ids)));
    for (const { turnId, ...next } of rows) out.set(turnId, next);
  }
  return out;
}

/**
 * The conversation of the turn after each of these, by the earlier turn's id: by the trace its key
 * names, which a turn with no call has too, else by its calls.
 */
export async function loadNextContents(
  projectId: string,
  turnIds: readonly string[],
  db: ContentDb = getDb(),
): Promise<Map<string, TurnContent>> {
  const next = await loadNextTurns(projectId, turnIds, db);
  const out = new Map<string, TurnContent>();
  if (next.size === 0) return out;
  const traceOf = new Map(
    [...next.values()].flatMap(({ id, turnKey }) =>
      turnKey.startsWith(OTLP_KEY) ? [[id, turnKey.slice(OTLP_KEY.length)] as const] : [],
    ),
  );
  const events = new Map<string, string[]>();
  for (const ids of chunks([...next.values()].map(({ id }) => id).filter((id) => !traceOf.has(id))))
    for (const row of await db
      .select({ turnId: traceTurnSteps.turnId, eventId: traceTurnSteps.traceEventId })
      .from(traceTurnSteps)
      .where(and(eq(traceTurnSteps.projectId, projectId), inArray(traceTurnSteps.turnId, ids))))
      events.set(row.turnId, [...(events.get(row.turnId) ?? []), row.eventId]);
  const [byTrace, byCalls] = await Promise.all([
    contentsByTrace(projectId, [...traceOf.values()], db),
    loadTurnContents(projectId, [...events], db),
  ]);
  for (const [turnId, { id }] of next) {
    const content = byTrace.get(traceOf.get(id) ?? "") ?? byCalls.get(id);
    if (content) out.set(turnId, content);
  }
  return out;
}

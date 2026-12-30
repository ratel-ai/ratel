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
  type TraceReader,
  traceReader,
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
/** Stored bytes of model calls read at once; in memory they are a few times that. */
const BATCH_BYTES = 8_000_000;

function chunks<T>(items: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export async function loadTurnContents(
  projectId: string,
  turns: ReadonlyArray<readonly [turnId: string, eventIds: readonly string[]]>,
  db: ContentDb = getDb(),
  /** Aborted, the read stops before its next query and throws. */
  signal?: AbortSignal,
): Promise<Map<string, TurnContent>> {
  const out = new Map<string, TurnContent>();
  const eventIds = [...new Set(turns.flatMap(([, ids]) => ids))];
  if (eventIds.length === 0) return out;
  const traceOf = new Map<string, string>();
  const client = await telemetryReadClient();
  for (const ids of chunks(eventIds)) {
    signal?.throwIfAborted();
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
  const byTrace = await contentsByTrace(projectId, [...turnTrace.values()], db, signal);
  for (const [turnId, trace] of turnTrace) {
    const content = byTrace.get(trace);
    if (content) out.set(turnId, content);
  }
  return out;
}

/** Model calls in reading order, in batches of at most this many stored bytes and `CHUNK` calls; a larger one goes alone. */
export function batchesOf<T extends { size: number }>(calls: readonly T[], most: number): T[][] {
  const out: T[][] = [];
  let bytes = 0;
  for (const call of calls) {
    const batch = out.at(-1);
    if (batch && batch.length < CHUNK && bytes + call.size <= most) batch.push(call);
    else {
      out.push([call]);
      bytes = 0;
    }
    bytes += call.size;
  }
  return out;
}

/**
 * The conversation each trace's model calls carried; a trace that kept none is absent. Every call
 * is read, because a helper agent's tools returned things that the last one does not carry, but
 * only a batch is in memory at once: each repeats the conversation so far.
 */
async function contentsByTrace(
  projectId: string,
  traceIds: readonly string[],
  db: ContentDb,
  signal?: AbortSignal,
): Promise<Map<string, TurnContent>> {
  const byTrace = new Map<string, TurnContent>();
  const at = sql`coalesce(${events.occurredAt}, ${events.receivedAt})`;
  for (const traces of chunks([...new Set(traceIds)])) {
    const calls = await db
      .select({
        id: events.id,
        traceId: events.traceId,
        // As stored, so nothing is unpacked to know it.
        size: sql<number>`pg_column_size(${events.payload})`.mapWith(Number),
      })
      .from(events)
      .where(and(eq(events.projectId, projectId), inArray(events.traceId, traces)))
      .orderBy(asc(events.traceId), asc(at), asc(events.id));
    const readers = new Map<string, TraceReader>();
    for (const batch of batchesOf(calls, BATCH_BYTES)) {
      signal?.throwIfAborted();
      const rows = await db
        .select({
          id: events.id,
          messages: sql<unknown>`${events.payload} -> 'messages'`,
          output: sql<unknown>`${events.payload} -> 'output'`,
          system: sql<unknown>`${events.payload} -> 'system'`,
        })
        .from(events)
        .where(
          and(
            eq(events.projectId, projectId),
            inArray(
              events.id,
              batch.map(({ id }) => id),
            ),
            sql`jsonb_typeof(${events.payload} -> 'messages') = 'array'`,
          ),
        );
      const callOf = new Map(rows.map(({ id, ...call }) => [id, call]));
      for (const { id, traceId } of batch) {
        const call = callOf.get(id);
        if (!call || traceId === null) continue;
        const reader = readers.get(traceId) ?? traceReader();
        readers.set(traceId, reader);
        reader.add(call);
      }
    }
    for (const [traceId, reader] of readers) {
      const content = reader.content();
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
  signal?: AbortSignal,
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
    contentsByTrace(projectId, [...traceOf.values()], db, signal),
    loadTurnContents(projectId, [...events], db, signal),
  ]);
  for (const [turnId, { id }] of next) {
    const content = byTrace.get(traceOf.get(id) ?? "") ?? byCalls.get(id);
    if (content) out.set(turnId, content);
  }
  return out;
}

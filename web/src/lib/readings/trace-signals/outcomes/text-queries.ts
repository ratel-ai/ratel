import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { GEN_AI } from "@/lib/ingest/otlp/constants";
import { buildTraceContentView } from "@/lib/ingest/otlp/content-view";
import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import { events, otelSpans } from "@/lib/ingest/otlp/schema";
import { traceEvents } from "@/lib/ingest/trace-events/schema";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import {
  chDate,
  eventsById,
  payloadFilled,
  payloadText,
  TRACE_EVENTS,
} from "@/lib/readings/trace-event-reads";
import { replyTextOf } from "@/lib/readings/trace-signals/self-corrections/replies";

/**
 * A model call's own reply: its last message, when the assistant wrote text in
 * it. Not every trailing assistant message: where the person's messages were
 * redacted out of the input, earlier replies sit right before it with nothing
 * between, and they are not this call's words.
 */
export function finalReplyOf(messages: unknown): string | null {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  return replyTextOf([messages[messages.length - 1]]);
}

import {
  OTLP_TURN_PREFIX,
  type SessionMessage,
} from "@/lib/readings/trace-signals/outcomes/model-read";

/**
 * The captured text the model layer reads (`model-read.ts`): the messages
 * people sent, the agent's replies and its search queries.
 *
 * PRIVACY: every read is bounded by the ids of one run's turns, and what is
 * read is handed to the caller to build questions from and drop. Nothing
 * here stores or logs text.
 */

export type TextDb = Pick<ReturnType<typeof getDb>, "select">;

const CHUNK = 500;
/** How far before the window a session's earlier message is still read as the exchange before a turn. */
const BEFORE_MS = 24 * 60 * 60 * 1000;
/** How far after the window a person's next message is still read. */
const AFTER_MS = 60 * 60 * 1000;
/** How far around the turns' steps a session's turn scopes are read for the next scope's reply. */
const SCOPE_MARGIN_MS = 24 * 60 * 60 * 1000;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/**
 * The messages people sent in these sessions around `range`, as SDK turn
 * scopes recorded them (`turn_start.user_message`), oldest first. A turn
 * scope with no message, or no turn id, is left out.
 */
export async function loadSessionMessages(
  projectId: string,
  sessionIds: readonly string[],
  range: { from: Date; to: Date },
  db: TextDb = getDb(),
): Promise<SessionMessage[]> {
  const from = new Date(range.from.getTime() - BEFORE_MS);
  const to = new Date(range.to.getTime() + AFTER_MS);
  const at = sql<Date>`coalesce(${traceEvents.occurredAt}, ${traceEvents.receivedAt})`;
  const out: SessionMessage[] = [];
  const client = await telemetryReadClient();
  for (const ids of chunks([...new Set(sessionIds)])) {
    const rows = client
      ? (
          await chRows<{
            sessionId: string | null;
            turnId: string | null;
            traceId: string | null;
            text: string | null;
            at: string;
          }>(
            client,
            ch`SELECT session_id AS sessionId, coalesce(turn_id, ${payloadText("turn_id")}) AS turnId,
                trace_id AS traceId, ${payloadText("user_message")} AS text, event_time AS at
              FROM ${TRACE_EVENTS}
              WHERE project_id = ${projectId} AND type = 'turn_start' AND session_id IN ${ids}
                AND event_time >= ${from} AND event_time <= ${to} AND ${payloadFilled("user_message")}
              ORDER BY event_time, id`,
          )
        ).map((row) => ({ ...row, at: chDate(row.at) }))
      : await db
          .select({
            sessionId: traceEvents.sessionId,
            turnId: sql<
              string | null
            >`coalesce(${traceEvents.turnId}, ${traceEvents.payload} ->> 'turn_id')`,
            traceId: traceEvents.traceId,
            text: sql<string | null>`${traceEvents.payload} ->> 'user_message'`,
            at: at.mapWith((value: string | Date) => new Date(value)),
          })
          .from(traceEvents)
          .where(
            and(
              eq(traceEvents.projectId, projectId),
              eq(traceEvents.type, "turn_start"),
              inArray(traceEvents.sessionId, ids),
              sql`${at} >= ${from} and ${at} <= ${to}`,
              sql`coalesce(${traceEvents.payload} ->> 'user_message', '') <> ''`,
            ),
          )
          .orderBy(asc(at));
    for (const row of rows) {
      const text = row.text?.trim();
      if (!row.sessionId || !row.turnId || !text) continue;
      out.push({
        sessionId: row.sessionId,
        turnId: row.turnId,
        traceId: row.traceId,
        text,
        at: row.at,
      });
    }
  }
  return out;
}

/**
 * The prompts of these sessions' OTel runs around `range`, oldest first: each
 * trace's first model call that carries one (`payload.prompt`, the ask as
 * Topics reads it), under the run's ledger key (`otlp:<trace id>`).
 */
export async function loadOtlpSessionPrompts(
  projectId: string,
  sessionIds: readonly string[],
  range: { from: Date; to: Date },
  db: TextDb = getDb(),
): Promise<SessionMessage[]> {
  const from = new Date(range.from.getTime() - BEFORE_MS);
  const to = new Date(range.to.getTime() + AFTER_MS);
  const at = sql<Date>`coalesce(${traceEvents.occurredAt}, ${traceEvents.receivedAt})`;
  const out: SessionMessage[] = [];
  const client = await telemetryReadClient();
  for (const ids of chunks([...new Set(sessionIds)])) {
    const rows = client
      ? (
          await chRows<{
            sessionId: string | null;
            traceId: string | null;
            text: string | null;
            at: string;
          }>(
            client,
            ch`SELECT session_id AS sessionId, trace_id AS traceId, ${payloadText("prompt")} AS text,
                event_time AS at
              FROM ${TRACE_EVENTS}
              WHERE project_id = ${projectId} AND type = ${OTLP_MODEL_CALL} AND session_id IN ${ids}
                AND event_time >= ${from} AND event_time <= ${to} AND ${payloadFilled("prompt")}
              ORDER BY event_time, id`,
          )
        ).map((row) => ({ ...row, at: chDate(row.at) }))
      : await db
          .select({
            sessionId: traceEvents.sessionId,
            traceId: traceEvents.traceId,
            text: sql<string | null>`${traceEvents.payload} ->> 'prompt'`,
            at: at.mapWith((value: string | Date) => new Date(value)),
          })
          .from(traceEvents)
          .where(
            and(
              eq(traceEvents.projectId, projectId),
              eq(traceEvents.type, OTLP_MODEL_CALL),
              inArray(traceEvents.sessionId, ids),
              sql`${at} >= ${from} and ${at} <= ${to}`,
              sql`coalesce(${traceEvents.payload} ->> 'prompt', '') <> ''`,
            ),
          )
          .orderBy(asc(at));
    const seen = new Set<string>();
    for (const row of rows) {
      const text = row.text?.trim();
      if (!row.sessionId || !row.traceId || !text || seen.has(row.traceId)) continue;
      seen.add(row.traceId);
      out.push({
        sessionId: row.sessionId,
        turnId: `${OTLP_TURN_PREFIX}${row.traceId}`,
        traceId: row.traceId,
        text,
        at: row.at,
      });
    }
  }
  return out;
}

/**
 * The agent's final reply of each of these traces: the reply of the last model
 * call that wrote any text. Content capture keeps a model call whole in
 * `events.payload.messages` (the input, then the output), while ingest strips
 * the same text from `otel_spans` (RC-449), so the calls are read first and a
 * span's output attribute is only the fallback for a trace with no stored
 * call. A trace with no captured output is absent.
 */
export async function loadReplies(
  projectId: string,
  traceIds: readonly string[],
  db: TextDb = getDb(),
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const ids of chunks([...new Set(traceIds)])) {
    // Each call's last message alone: its reply is there, and the input it carries along is not read.
    const calls = await db
      .select({
        traceId: events.traceId,
        last: sql<unknown>`${events.payload} -> 'messages' -> -1`,
      })
      .from(events)
      .where(and(eq(events.projectId, projectId), inArray(events.traceId, ids)))
      .orderBy(asc(sql`coalesce(${events.occurredAt}, ${events.receivedAt})`), asc(events.id));
    for (const call of calls) {
      const reply = call.traceId && call.last != null ? finalReplyOf([call.last]) : null;
      // Oldest first, so the last call that wrote text is the one kept.
      if (reply && call.traceId) out.set(call.traceId, reply);
    }
    const missing = ids.filter((id) => !out.has(id));
    if (missing.length === 0) continue;
    const client = await telemetryReadClient();
    const rows = client
      ? (
          await chRows<{ traceId: string; spanId: string; output: string }>(
            client,
            // The raw JSON of the attribute, as `->` reads it.
            ch`SELECT trace_id AS traceId, span_id AS spanId,
                JSONExtractRaw(attributes_json, ${GEN_AI.outputMessages}) AS output
              FROM spans FINAL
              WHERE project_id = ${projectId} AND trace_id IN ${missing}
                AND JSONHas(attributes_json, ${GEN_AI.outputMessages})
              ORDER BY ended_at`,
          )
        ).map((row) => ({ ...row, output: JSON.parse(row.output) as unknown }))
      : await db
          .select({
            traceId: otelSpans.traceId,
            spanId: otelSpans.spanId,
            output: sql<unknown>`${otelSpans.attributes} -> ${GEN_AI.outputMessages}`,
          })
          .from(otelSpans)
          .where(
            and(
              eq(otelSpans.projectId, projectId),
              inArray(otelSpans.traceId, missing),
              sql`jsonb_exists(${otelSpans.attributes}, ${GEN_AI.outputMessages})`,
            ),
          )
          .orderBy(asc(otelSpans.endedAt));
    for (const row of rows) {
      const view = buildTraceContentView([
        {
          spanId: row.spanId,
          name: "",
          spanClass: "llm",
          durationMs: 0,
          statusCode: 0,
          attributes: { [GEN_AI.outputMessages]: row.output },
        },
      ]);
      const reply = view.messages.findLast(
        (message) => message.role === "assistant" && message.text.trim() !== "",
      );
      if (reply) out.set(row.traceId, reply.text);
    }
  }
  return out;
}

/** The query text of these search events, by event id; an event with none is absent. */
export async function loadSearchQueries(
  projectId: string,
  eventIds: readonly string[],
  db: TextDb = getDb(),
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const client = await telemetryReadClient();
  if (client) {
    const rows = await eventsById<{ id: string; query: string | null }>(
      client,
      projectId,
      eventIds,
      ch`id, query`,
    );
    for (const row of rows) if (row.query?.trim()) out.set(row.id, row.query);
    return out;
  }
  for (const ids of chunks([...new Set(eventIds)])) {
    const rows = await db
      .select({ id: traceEvents.id, query: traceEvents.query })
      .from(traceEvents)
      .where(and(eq(traceEvents.projectId, projectId), inArray(traceEvents.id, ids)));
    for (const row of rows) if (row.query?.trim()) out.set(row.id, row.query);
  }
  return out;
}

/**
 * The agent's reply in each of these turns, by turn id: the reply of the trace
 * the turn's first steps belong to (`loadReplies`). A turn whose trace has no
 * captured output is absent.
 */
export async function loadTurnReplies(
  projectId: string,
  turns: ReadonlyArray<readonly [string, readonly string[]]>,
  db: TextDb = getDb(),
): Promise<Map<string, string>> {
  const eventIds = [...new Set(turns.flatMap(([, ids]) => ids))];
  const traceOf = new Map<string, string>();
  const client = await telemetryReadClient();
  for (const ids of chunks(eventIds)) {
    const rows = client
      ? await eventsById<{ id: string; traceId: string | null }>(
          client,
          projectId,
          ids,
          ch`id, trace_id AS traceId`,
        )
      : await db
          .select({ id: traceEvents.id, traceId: traceEvents.traceId })
          .from(traceEvents)
          .where(and(eq(traceEvents.projectId, projectId), inArray(traceEvents.id, ids)));
    for (const row of rows) if (row.traceId) traceOf.set(row.id, row.traceId);
  }
  const turnTrace = new Map<string, string>();
  for (const [turnId, ids] of turns) {
    const trace = ids.map((id) => traceOf.get(id)).find((id) => id !== undefined);
    if (trace) turnTrace.set(turnId, trace);
  }
  const replies =
    turnTrace.size > 0
      ? await loadReplies(projectId, [...new Set(turnTrace.values())], db)
      : new Map<string, string>();
  const out = new Map<string, string>();
  for (const [turnId, trace] of turnTrace) {
    const reply = replies.get(trace);
    if (reply) out.set(turnId, reply);
  }
  return out;
}

/**
 * The agent's reply in the turn scope after each of these turns, by turn id,
 * where the SDK reports turn scopes (`turn_start`): the scopes of the turn's
 * session in order, and the reply of the trace of the scope after the turn's
 * own. A scope with no call (a "thanks" the agent answered) has no turn of its
 * own, but its reply is still the one after the turn before it. A turn whose
 * session reports no scopes is absent. A turn of a session that does, with
 * nothing to read, maps to "": it is its session's last, its next scope
 * carries the person's own message (their words are read instead,
 * `model-read.ts`, never guessed from the reply), or no reply was captured.
 */
export async function loadNextScopeReplies(
  projectId: string,
  turns: ReadonlyArray<readonly [turnId: string, sessionId: string, eventIds: readonly string[]]>,
  db: TextDb = getDb(),
): Promise<Map<string, string>> {
  const eventIds = [...new Set(turns.flatMap(([, , ids]) => ids))];
  const traceOf = new Map<string, string>();
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  const stepAt = sql<Date>`coalesce(${traceEvents.occurredAt}, ${traceEvents.receivedAt})`;
  const client = await telemetryReadClient();
  for (const ids of chunks(eventIds)) {
    const rows = client
      ? (
          await eventsById<{ id: string; traceId: string | null; at: string }>(
            client,
            projectId,
            ids,
            ch`id, trace_id AS traceId, event_time AS at`,
          )
        ).map((row) => ({ ...row, at: chDate(row.at) }))
      : await db
          .select({
            id: traceEvents.id,
            traceId: traceEvents.traceId,
            at: stepAt.mapWith((value: string | Date) => new Date(value)),
          })
          .from(traceEvents)
          .where(and(eq(traceEvents.projectId, projectId), inArray(traceEvents.id, ids)));
    for (const row of rows) {
      if (!row.traceId) continue;
      traceOf.set(row.id, row.traceId);
      first = Math.min(first, row.at.getTime());
      last = Math.max(last, row.at.getTime());
    }
  }
  if (traceOf.size === 0) return new Map();
  // Only the scopes around the turns: a turn's own scope opens before its steps, and the next one follows.
  const from = new Date(first - SCOPE_MARGIN_MS);
  const to = new Date(last + SCOPE_MARGIN_MS);
  // Per session: its scopes in order, and each scope's place in that order.
  const scopes = new Map<string, { list: string[]; at: Map<string, number> }>();
  const worded = new Set<string>();
  for (const ids of chunks([...new Set(turns.map(([, sessionId]) => sessionId))])) {
    const rows = client
      ? (
          await chRows<{
            sessionId: string | null;
            traceId: string | null;
            worded: boolean | number;
          }>(
            client,
            ch`SELECT session_id AS sessionId, trace_id AS traceId,
                ${payloadFilled("user_message")} AS worded
              FROM ${TRACE_EVENTS}
              WHERE project_id = ${projectId} AND type = 'turn_start' AND session_id IN ${ids}
                AND event_time >= ${from} AND event_time <= ${to}
              ORDER BY event_time, id`,
          )
        ).map((row) => ({ ...row, worded: Boolean(row.worded) }))
      : await db
          .select({
            sessionId: traceEvents.sessionId,
            traceId: traceEvents.traceId,
            worded: sql<boolean>`coalesce(${traceEvents.payload} ->> 'user_message', '') <> ''`,
          })
          .from(traceEvents)
          .where(
            and(
              eq(traceEvents.projectId, projectId),
              eq(traceEvents.type, "turn_start"),
              inArray(traceEvents.sessionId, ids),
              sql`${stepAt} >= ${from} and ${stepAt} <= ${to}`,
            ),
          )
          .orderBy(asc(stepAt), asc(traceEvents.id));
    for (const row of rows) {
      if (!row.sessionId || !row.traceId) continue;
      if (row.worded) worded.add(row.traceId);
      const session = scopes.get(row.sessionId) ?? { list: [], at: new Map<string, number>() };
      // A scope reported twice keeps its first place.
      if (!session.at.has(row.traceId)) {
        session.at.set(row.traceId, session.list.length);
        session.list.push(row.traceId);
      }
      scopes.set(row.sessionId, session);
    }
  }
  const nextTrace = new Map<string, string>();
  const scoped = new Set<string>();
  for (const [turnId, sessionId, ids] of turns) {
    const trace = ids.map((id) => traceOf.get(id)).find((id) => id !== undefined);
    const session = scopes.get(sessionId);
    const place = trace ? session?.at.get(trace) : undefined;
    if (!session || place === undefined) continue;
    scoped.add(turnId);
    const next = session.list[place + 1];
    if (next && !worded.has(next)) nextTrace.set(turnId, next);
  }
  const replies =
    nextTrace.size > 0
      ? await loadReplies(projectId, [...new Set(nextTrace.values())], db)
      : new Map<string, string>();
  const out = new Map<string, string>();
  for (const turnId of scoped) out.set(turnId, replies.get(nextTrace.get(turnId) ?? "") ?? "");
  return out;
}

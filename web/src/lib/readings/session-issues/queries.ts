import { type SQL, sql } from "drizzle-orm";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import {
  EVENT_TIME_MS_INT,
  payloadHas,
  payloadIs,
  payloadText,
  TRACE_EVENTS,
} from "@/lib/readings/trace-event-reads";
import {
  DEFAULT_PROBLEM_THRESHOLDS,
  type ProblemThresholds,
} from "@/lib/readings/trace-problems/thresholds";
import {
  CALL_END_EVENT_TYPES,
  MODEL_CALL_TYPE,
  PROBLEM_EVENT_TYPES,
} from "@/lib/readings/trace-problems/timeline";
import type { ProblemEventRow } from "@/lib/readings/trace-problems/types";

/**
 * The one read behind Session issues: a project's `trace_events` of the types
 * the detectors read, in a window, newest first and capped. The session page
 * takes the same select for one session, and each tool's usual duration from
 * an aggregate, to mark an issue's calls.
 *
 * The payload never leaves the database: a model call's payload holds its
 * prompts, so the few fields the detectors need are picked out of it in SQL.
 */

export const DEFAULT_PROBLEM_ROW_LIMIT = 120_000;
/** As much of an error message as is read: a fingerprint and a sample use far less. */
const MAX_ERROR_CHARS = 2_000;

/**
 * The most rows one read takes. The readings layer reads no environment, so a caller that wants
 * another limit passes `TRACE_PROBLEMS_ROW_LIMIT` in `env`; without it this is the default.
 */
export function problemRowLimit(env: Record<string, string | undefined> = {}): number {
  const raw = Number(env.TRACE_PROBLEMS_ROW_LIMIT);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : DEFAULT_PROBLEM_ROW_LIMIT;
}

export interface ProblemWindow {
  from: Date;
  to: Date;
}

export interface ProblemEventsRead {
  /** Newest first. */
  rows: ProblemEventRow[];
  /** The window held more rows than the limit: the oldest were left out. */
  truncated: boolean;
}

const EVENT_TIME = sql`coalesce(occurred_at, received_at)`;

/**
 * The select itself, on `trace_events_project_type_time_idx`. A window of a
 * session can start mid-call: the timeline takes an end without its start.
 */
export function problemEventsQuery(
  projectId: string,
  window: ProblemWindow,
  limit: number,
  sessionId?: string,
): SQL {
  const types = sql.join(
    PROBLEM_EVENT_TYPES.map((type) => sql`${type}`),
    sql`, `,
  );
  // One session's rows: the window is still what the index narrows by.
  const session =
    sessionId === undefined ? sql`session_id is not null` : sql`session_id = ${sessionId}`;
  return sql`
    select id::text as id, type, session_id,
           (extract(epoch from ${EVENT_TIME}) * 1000)::bigint as at_ms,
           invocation_id, tool_id, took_ms,
           left(coalesce(error_message, payload->>'error'), ${MAX_ERROR_CHARS}) as error,
           case when jsonb_typeof(payload->'args_size_bytes') = 'number' then (payload->>'args_size_bytes')::float8 end as args_bytes,
           payload->>'arg_hash' as arg_hash,
           payload->>'requested_tool_id' as requested_tool_id,
           payload->>'model' as model,
           coalesce(harness, payload->>'agent') as segment,
           trace_id,
           payload->>'finish_reason' as finish_reason,
           payload->>'result_error' as result_error,
           (payload->'result_empty') is not null as result_captured,
           input_tokens, output_tokens, cost_usd,
           -- A model call's cached input lives on its span; only model calls look it up, on (project_id, trace_id).
           case when type = ${MODEL_CALL_TYPE} and trace_id is not null and span_id is not null then (
             select s.cached_tokens from otel_spans s
              where s.project_id = trace_events.project_id and s.trace_id = trace_events.trace_id and s.span_id = trace_events.span_id
              limit 1) end as cached_tokens
      from trace_events
     where project_id = ${projectId}
       and type in (${types})
       and ${session}
       and ${EVENT_TIME} >= ${window.from.toISOString()}::timestamptz
       and ${EVENT_TIME} <= ${window.to.toISOString()}::timestamptz
     order by ${EVENT_TIME} desc, id desc
     limit ${limit}`;
}

interface StoredRow extends Record<string, unknown> {
  id: string;
  type: string;
  session_id: string | null;
  at_ms: string | number;
  invocation_id: string | null;
  tool_id: string | null;
  took_ms: number | null;
  error: string | null;
  args_bytes: string | number | null;
  arg_hash: string | null;
  requested_tool_id: string | null;
  model: string | null;
  segment: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: string | number | null;
  cached_tokens: number | null;
  trace_id: string | null;
  finish_reason: string | null;
  result_error: string | null;
  result_captured: boolean | number | null;
}

type ChClient = NonNullable<Awaited<ReturnType<typeof telemetryReadClient>>>;

/**
 * `problemEventsQuery` on ClickHouse (ADR-0025): the same rows from the copy of the events, and
 * each model call's cached input from its span there, in a second read.
 */
async function problemEventsFromClickHouse(
  client: ChClient,
  projectId: string,
  window: ProblemWindow,
  limit: number,
  sessionId?: string,
): Promise<StoredRow[]> {
  const rows = await chRows<StoredRow & { span_id: string | null }>(
    client,
    ch`SELECT id, type, session_id, ${EVENT_TIME_MS_INT} AS at_ms, invocation_id, tool_id, took_ms,
        leftUTF8(coalesce(error_message, ${payloadText("error")}), ${raw(String(MAX_ERROR_CHARS))}) AS error,
        if(${payloadIs("number", "args_size_bytes")}, JSONExtractFloat(payload, 'args_size_bytes'), NULL)
          AS args_bytes,
        ${payloadText("arg_hash")} AS arg_hash, ${payloadText("requested_tool_id")} AS requested_tool_id,
        ${payloadText("model")} AS model, coalesce(harness, ${payloadText("agent")}) AS segment,
        trace_id, span_id, ${payloadText("finish_reason")} AS finish_reason,
        ${payloadText("result_error")} AS result_error,
        ${payloadHas("result_empty")} AS result_captured,
        input_tokens, output_tokens, cost_usd, CAST(NULL, 'Nullable(Int64)') AS cached_tokens
      FROM ${TRACE_EVENTS}
      WHERE project_id = ${projectId} AND type IN ${[...PROBLEM_EVENT_TYPES]}
        AND ${sessionId === undefined ? ch`session_id IS NOT NULL` : ch`session_id = ${sessionId}`}
        AND event_time >= ${window.from} AND event_time <= ${window.to}
      ORDER BY event_time DESC, id DESC
      LIMIT ${raw(String(Math.trunc(limit)))}`,
  );
  const calls = rows.filter(
    (row) => row.type === MODEL_CALL_TYPE && row.trace_id !== null && row.span_id !== null,
  );
  const cached = new Map<string, number | null>();
  for (let i = 0; i < calls.length; i += 1_000) {
    const chunk = calls.slice(i, i + 1_000);
    const spans = await chRows<{ trace_id: string; span_id: string; cached: number | null }>(
      client,
      ch`SELECT trace_id, span_id, any(cached_tokens) AS cached FROM spans FINAL
        WHERE project_id = ${projectId} AND trace_id IN ${[...new Set(chunk.map((row) => row.trace_id as string))]}
          AND span_id IN ${[...new Set(chunk.map((row) => row.span_id as string))]}
        GROUP BY trace_id, span_id`,
    );
    for (const span of spans) cached.set(`${span.trace_id}\u0000${span.span_id}`, span.cached);
  }
  return rows.map(({ span_id, ...row }) => ({
    ...row,
    cached_tokens:
      row.type === MODEL_CALL_TYPE && row.trace_id !== null && span_id !== null
        ? (cached.get(`${row.trace_id}\u0000${span_id}`) ?? null)
        : null,
  }));
}

const numberOrNull = (value: string | number | null): number | null => {
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** The window's rows, newest first, at most `limit` of them. */
export function readProblemEvents(
  db: BoundReadDb,
  projectId: string,
  window: ProblemWindow,
  limit: number = problemRowLimit(),
): Promise<ProblemEventsRead> {
  return readEvents(db, projectId, window, limit);
}

/** The most rows the read of one session takes: far more than a session holds. */
export const SESSION_EVENT_ROW_LIMIT = 20_000;

/** One session's rows inside a window (its turns say when it ran), newest first, at most `limit` of them. */
export function readSessionProblemEvents(
  db: BoundReadDb,
  projectId: string,
  sessionId: string,
  window: ProblemWindow,
  limit: number = SESSION_EVENT_ROW_LIMIT,
): Promise<ProblemEventsRead> {
  return readEvents(db, projectId, window, limit, sessionId);
}

async function readEvents(
  db: BoundReadDb,
  projectId: string,
  window: ProblemWindow,
  limit: number,
  sessionId?: string,
): Promise<ProblemEventsRead> {
  // One more than the limit, to know whether anything was left out.
  const client = await telemetryReadClient();
  const stored = client
    ? await problemEventsFromClickHouse(client, projectId, window, limit + 1, sessionId)
    : (await db.execute<StoredRow>(problemEventsQuery(projectId, window, limit + 1, sessionId)))
        .rows;
  const truncated = stored.length > limit;
  const rows = (truncated ? stored.slice(0, limit) : stored).map((row) => ({
    id: row.id,
    type: row.type,
    sessionId: row.session_id,
    at: Number(row.at_ms),
    invocationId: row.invocation_id,
    toolId: row.tool_id,
    tookMs: row.took_ms,
    error: row.error,
    argsBytes: numberOrNull(row.args_bytes),
    argHash: row.arg_hash,
    requestedToolId: row.requested_tool_id,
    model: row.model,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    costUsd: numberOrNull(row.cost_usd),
    segment: row.segment,
    cachedTokens: row.cached_tokens,
    traceId: row.trace_id,
    finishReason: row.finish_reason,
    // Set only where the result was read, so rows of events without one are as before.
    ...(row.result_error ? { resultError: row.result_error } : {}),
    ...(row.result_captured === true || row.result_captured === 1 ? { resultCaptured: true } : {}),
  }));
  return { rows, truncated };
}

/**
 * These tools' usual duration over a window, as `toolMedians` reads it from
 * the window's timelines: the median of the calls that say how long they took
 * (the lower of the two middle ones), for the tools with enough calls to have
 * one. An aggregate, so the session page gets it without the window's rows.
 */
export async function readToolMedians(
  db: BoundReadDb,
  projectId: string,
  toolIds: readonly string[],
  window: ProblemWindow,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): Promise<Map<string, number>> {
  if (toolIds.length === 0) return new Map();
  const types = sql.join(
    CALL_END_EVENT_TYPES.map((type) => sql`${type}`),
    sql`, `,
  );
  const tools = sql.join(
    toolIds.map((toolId) => sql`${toolId}`),
    sql`, `,
  );
  const client = await telemetryReadClient();
  if (client) {
    // ClickHouse (ADR-0025): the lower middle value, as `percentile_disc(0.5)`.
    const rows = await chRows<{ tool_id: string; median_ms: number }>(
      client,
      ch`SELECT tool_id, quantileExactLow(0.5)(took_ms) AS median_ms FROM ${TRACE_EVENTS}
        WHERE project_id = ${projectId} AND type IN ${[...CALL_END_EVENT_TYPES]}
          AND tool_id IN ${[...toolIds]} AND session_id IS NOT NULL AND took_ms IS NOT NULL
          AND event_time >= ${window.from} AND event_time <= ${window.to}
        GROUP BY tool_id
        HAVING count() >= ${t.slowMinToolCalls}`,
    );
    return new Map(rows.map((row) => [row.tool_id, Number(row.median_ms)]));
  }
  const result = await db.execute<{ tool_id: string; median_ms: string | number }>(sql`
    select tool_id, percentile_disc(0.5) within group (order by took_ms) as median_ms
      from trace_events
     where project_id = ${projectId}
       and type in (${types})
       and tool_id in (${tools})
       and session_id is not null
       and took_ms is not null
       and ${EVENT_TIME} >= ${window.from.toISOString()}::timestamptz
       and ${EVENT_TIME} <= ${window.to.toISOString()}::timestamptz
     group by tool_id
    having count(*) >= ${t.slowMinToolCalls}`);
  return new Map(result.rows.map((row) => [row.tool_id, Number(row.median_ms)]));
}

/**
 * The tools the project declared to its catalog (by id and by name), so an
 * issue whose change is to a tool the project does not own is withheld. Null
 * when it declared none: ownership is then unknown, and said as a gap.
 */
export async function readOwnedTools(
  db: BoundReadDb,
  projectId: string,
): Promise<Set<string> | null> {
  const result = await db.execute<{ entry_id: string; name: string }>(sql`
    select entry_id, name from runtime_catalog_entries where project_id = ${projectId}`);
  if (result.rows.length === 0) return null;
  return new Set(result.rows.flatMap((row) => [row.entry_id, row.name]));
}

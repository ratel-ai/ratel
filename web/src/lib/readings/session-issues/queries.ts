import type { ClickHouseClient } from "@clickhouse/client";
import { sql } from "drizzle-orm";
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
  reasoning_tokens: number | null;
  trace_id: string | null;
  finish_reason: string | null;
  result_error: string | null;
  result_captured: boolean | number | null;
}

/**
 * The select itself, from ClickHouse (ADR-0025). A window of a session can start mid-call: the
 * timeline takes an end without its start. Each model call's cached input and reasoning
 * tokens are on its span, read in a second step.
 */
async function problemEventsFromClickHouse(
  client: ClickHouseClient,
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
        input_tokens, output_tokens, cost_usd, CAST(NULL, 'Nullable(Int64)') AS cached_tokens,
        CAST(NULL, 'Nullable(Int64)') AS reasoning_tokens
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
  const onSpan = new Map<string, { cached: number | null; reasoning: number | null }>();
  for (let i = 0; i < calls.length; i += 1_000) {
    const chunk = calls.slice(i, i + 1_000);
    const spans = await chRows<{
      trace_id: string;
      span_id: string;
      cached: number | null;
      reasoning: number | null;
    }>(
      client,
      ch`SELECT trace_id, span_id, any(cached_tokens) AS cached,
          any(reasoning_tokens) AS reasoning FROM spans FINAL
        WHERE project_id = ${projectId} AND trace_id IN ${[...new Set(chunk.map((row) => row.trace_id as string))]}
          AND span_id IN ${[...new Set(chunk.map((row) => row.span_id as string))]}
        GROUP BY trace_id, span_id`,
    );
    for (const span of spans) onSpan.set(`${span.trace_id}\u0000${span.span_id}`, span);
  }
  return rows.map(({ span_id, ...row }) => {
    const span =
      row.type === MODEL_CALL_TYPE && row.trace_id !== null && span_id !== null
        ? onSpan.get(`${row.trace_id}\u0000${span_id}`)
        : undefined;
    return {
      ...row,
      cached_tokens: span?.cached ?? null,
      reasoning_tokens: span?.reasoning ?? null,
    };
  });
}

const numberOrNull = (value: string | number | null): number | null => {
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * The window's rows, newest first, at most `limit` of them. `_db` is the Postgres handle the
 * callers still pass; the events are read from ClickHouse.
 */
export function readProblemEvents(
  _db: BoundReadDb,
  projectId: string,
  window: ProblemWindow,
  limit: number = problemRowLimit(),
): Promise<ProblemEventsRead> {
  return readEvents(projectId, window, limit);
}

/** The most rows the read of one session takes: far more than a session holds. */
export const SESSION_EVENT_ROW_LIMIT = 20_000;

/** One session's rows inside a window (its turns say when it ran), newest first, at most `limit` of them. */
export function readSessionProblemEvents(
  _db: BoundReadDb,
  projectId: string,
  sessionId: string,
  window: ProblemWindow,
  limit: number = SESSION_EVENT_ROW_LIMIT,
): Promise<ProblemEventsRead> {
  return readEvents(projectId, window, limit, sessionId);
}

async function readEvents(
  projectId: string,
  window: ProblemWindow,
  limit: number,
  sessionId?: string,
): Promise<ProblemEventsRead> {
  // One more than the limit, to know whether anything was left out.
  const stored = await problemEventsFromClickHouse(
    await telemetryReadClient(),
    projectId,
    window,
    limit + 1,
    sessionId,
  );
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
    ...(row.reasoning_tokens === null ? {} : { reasoningTokens: Number(row.reasoning_tokens) }),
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
  _db: BoundReadDb,
  projectId: string,
  toolIds: readonly string[],
  window: ProblemWindow,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): Promise<Map<string, number>> {
  if (toolIds.length === 0) return new Map();
  // The lower middle value, as `percentile_disc(0.5)` gave it.
  const rows = await chRows<{ tool_id: string; median_ms: number }>(
    await telemetryReadClient(),
    ch`SELECT tool_id, quantileExactLow(0.5)(took_ms) AS median_ms FROM ${TRACE_EVENTS}
      WHERE project_id = ${projectId} AND type IN ${[...CALL_END_EVENT_TYPES]}
        AND tool_id IN ${[...toolIds]} AND session_id IS NOT NULL AND took_ms IS NOT NULL
        AND event_time >= ${window.from} AND event_time <= ${window.to}
      GROUP BY tool_id
      HAVING count() >= ${t.slowMinToolCalls}`,
  );
  return new Map(rows.map((row) => [row.tool_id, Number(row.median_ms)]));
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

import type { ClickHouseClient } from "@clickhouse/client";
import { NON_ROUND_TRIP_OPERATIONS } from "@/lib/ingest/otlp/constants";
import type { OtelSpan } from "@/lib/ingest/otlp/schema";
import { ch, chRows, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";
import {
  FULL_SPAN_COLUMNS,
  type FullSpanRow,
  toOtelSpan,
} from "@/lib/synthesis/traces/clickhouse/queries";
import { GEN_AI_LOG_EVENT_NAMES } from "./log-rows";
import type { SpanKey, StoredGenAiLog, TimeWindow } from "./semconv/gen-ai-logs";

/**
 * The reads of stored spans and logs that the ingest makes, on ClickHouse, their only store
 * (ADR-0025). A read of a row the same batch wrote sees it, on any replica: the write
 * waited for all of them (`readAfterWriteSettings`).
 */

/** `findStoredOtelSpans` on ClickHouse: which of these span rows are stored. */
export async function storedSpanIds(
  client: ClickHouseClient,
  projectId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await chRows<{ id: string }>(
    client,
    ch`SELECT DISTINCT id FROM spans FINAL
      WHERE project_id = ${projectId} AND id IN ${[...new Set(ids)]}`,
  );
  return new Set(rows.map((row) => row.id));
}

/** `findTracesWithModelCalls` on ClickHouse. */
export async function tracesWithModelCalls(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
): Promise<Set<string>> {
  if (traceIds.length === 0) return new Set();
  const rows = await chRows<{ trace_id: string }>(
    client,
    ch`SELECT DISTINCT trace_id FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...new Set(traceIds)]}
        AND span_class = 'llm_call'
        AND (operation_name IS NULL OR operation_name NOT IN ${[...NON_ROUND_TRIP_OPERATIONS]})`,
  );
  return new Set(rows.map((row) => row.trace_id));
}

/**
 * Every stored span of these traces, as `otel_spans` rows. With `window`, only the spans that
 * start in it: the table sorts by project and day before the trace, so without it the read covers
 * every day of the project.
 */
export async function spansOfTraces(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
  window?: TimeWindow,
): Promise<OtelSpan[]> {
  if (traceIds.length === 0) return [];
  const rows = await chRows<FullSpanRow>(
    client,
    ch`SELECT ${FULL_SPAN_COLUMNS} FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...new Set(traceIds)]}
        ${window ? ch`AND started_at BETWEEN ${window.from} AND ${window.to}` : raw("")}`,
  );
  return rows.map(toOtelSpan);
}

/**
 * The stored `gen_ai` log records of these spans, as `otel_logs` holds them. With `window`, only
 * the records that occurred in it: the table sorts by project and day before the trace, so without
 * it the read covers every day of the project.
 */
export async function genAiLogsOf(
  client: ClickHouseClient,
  projectId: string,
  keys: readonly SpanKey[],
  window?: TimeWindow,
): Promise<StoredGenAiLog[]> {
  if (keys.length === 0) return [];
  const wanted = new Set(keys.map((key) => `${key.traceId}:${key.spanId}`));
  const rows = await chRows<{
    traceId: string;
    spanId: string | null;
    eventName: string;
    occurredAt: string;
    attributes: Record<string, string>;
    attributesJson: string;
    body: string | null;
  }>(
    client,
    ch`SELECT trace_id AS traceId, span_id AS spanId, event_name AS eventName,
        occurred_at AS occurredAt, attributes, attributes_json AS attributesJson, body
      FROM logs FINAL
      WHERE project_id = ${projectId}
        AND trace_id IN ${[...new Set(keys.map((key) => key.traceId))]}
        AND span_id IN ${[...new Set(keys.map((key) => key.spanId))]}
        AND event_name IN ${[...GEN_AI_LOG_EVENT_NAMES]}
        ${window ? ch`AND occurred_at BETWEEN ${window.from} AND ${window.to}` : raw("")}`,
  );
  return rows.flatMap((row) =>
    row.traceId && row.spanId && wanted.has(`${row.traceId}:${row.spanId}`)
      ? [
          {
            traceId: row.traceId,
            spanId: row.spanId,
            eventName: row.eventName,
            occurredAt: fromChDateTime(row.occurredAt),
            // A row written before `attributes_json` (migration 0014) has its Map only.
            attributes: row.attributesJson
              ? (JSON.parse(row.attributesJson) as Record<string, unknown>)
              : row.attributes,
            body: row.body === null ? null : (JSON.parse(row.body) as unknown),
          },
        ]
      : [],
  );
}

/** After each place a key can have in a mapping (`run-sessions.ts`). */
const NO_RANK = 32_767;

/** The session a run of each trace takes from its spans (`settleRunSessions`), with its rank. */
export type TraceSession = { traceId: string; sessionId: string; rank: number };

/**
 * Per trace, the first session id of its spans: the lowest `session_key_rank` (none last), a
 * conversation id before an MCP transport session, then the start order. As the `first` of
 * `settleRunSessions` on Postgres.
 */
export async function firstSessionOfTraces(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
): Promise<TraceSession[]> {
  if (traceIds.length === 0) return [];
  const traces = [...new Set(traceIds)];
  return chRows<TraceSession>(
    client,
    ch`SELECT trace_id AS traceId, assumeNotNull(session_id) AS sessionId,
        ifNull(session_key_rank, ${raw(String(NO_RANK))}) AS rank
      FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${traces} AND session_id IS NOT NULL
      ORDER BY trace_id, rank,
        (trace_id, assumeNotNull(session_id)) IN (
          SELECT trace_id, assumeNotNull(mcp_session_id) FROM spans FINAL
          WHERE project_id = ${projectId} AND trace_id IN ${traces}
            AND mcp_session_id IS NOT NULL
        ),
        started_at, span_id
      LIMIT 1 BY trace_id`,
  );
}

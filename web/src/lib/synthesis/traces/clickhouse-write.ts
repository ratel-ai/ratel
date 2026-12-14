import { sql } from "drizzle-orm";
import { spanRetentionDays } from "@/lib/jobs/retention";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/backfill";
import { type BuiltRow, chMapOf, chTimeOf, numericText } from "@/lib/platform/clickhouse/only";
import {
  type CopyRow,
  chMap,
  chTime,
  keyList,
  selectRows,
  type TableReader,
} from "@/lib/platform/clickhouse/write";
import type { otelTraceSummaries } from "@/lib/synthesis/traces/schema";

/**
 * The ClickHouse reader of `otel_trace_summaries` (to `traces`), ADR-0025. Each recompute of a
 * summary writes its trace (`recomputeTraceSummaries`). `updated_at` is
 * the Postgres value, to the microsecond: alerts read it as `known_at`.
 */
export const tracesReader: TableReader = {
  table: "traces",
  keyExpr: "trace_id",
  read: (db, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select t.project_id::text as project_id, t.trace_id,
          ${chTime(sql`t.started_at`)} as started_at, t.duration_ms, t.has_error, t.root_error,
          t.run_failed, t.input_tokens, t.output_tokens, t.cost_usd::text as cost_usd,
          t.tool_calls, t.llm_calls, t.first_input_tokens, t.idle_ms, t.max_gap_ms,
          t.finish_reason, t.ttft_ms, t.models, t.tools, t.agents, t.mcp_servers, t.service_name,
          t.environment, t.geo_country, t.geo_region, t.session_id, t.end_user_id,
          ${chMap(sql`t.properties`)} as properties,
          ${chTime(sql`t.spans_max_received_at`)} as spans_max_received_at,
          ${chTime(sql`t.updated_at`)} as updated_at, ${version}::int8 as version, 0 as is_deleted,
          t.trace_id as _key
        from otel_trace_summaries t
        where t.project_id = ${projectId}::uuid and t.trace_id in ${keyList(keys)}`,
    ),
};

/** A trace summary as the sweep computes it: the columns of `otel_trace_summaries`. */
export type TraceSummaryRow = typeof otelTraceSummaries.$inferInsert;

/**
 * The `traces` row of a summary as Postgres would store it, without a Postgres read: the builder
 * of the setting `telemetry.clickhouse.only` (`platform/clickhouse/only.ts`). Same columns,
 * defaults and text as {@link tracesReader} (`only-builders` integration test). `updatedAt`
 * stands for the column's `now()` when the row has none.
 */
export function buildTraceRow(row: TraceSummaryRow, version: number, updatedAt: Date): BuiltRow {
  const nullable = <T>(value: T | null | undefined): T | null => value ?? null;
  return {
    project_id: row.projectId,
    trace_id: row.traceId,
    started_at: chTimeOf(row.startedAt),
    duration_ms: row.durationMs,
    has_error: row.hasError,
    root_error: nullable(row.rootError),
    run_failed: nullable(row.runFailed),
    input_tokens: row.inputTokens,
    output_tokens: row.outputTokens,
    cost_usd: numericText(row.costUsd, 6),
    tool_calls: nullable(row.toolCalls),
    llm_calls: nullable(row.llmCalls),
    first_input_tokens: nullable(row.firstInputTokens),
    idle_ms: nullable(row.idleMs),
    max_gap_ms: nullable(row.maxGapMs),
    finish_reason: nullable(row.finishReason),
    ttft_ms: nullable(row.ttftMs),
    models: row.models ?? [],
    tools: row.tools ?? [],
    agents: row.agents ?? [],
    mcp_servers: row.mcpServers ?? [],
    service_name: nullable(row.serviceName),
    environment: nullable(row.environment),
    geo_country: nullable(row.geoCountry),
    geo_region: nullable(row.geoRegion),
    session_id: nullable(row.sessionId),
    end_user_id: nullable(row.endUserId),
    properties: chMapOf(row.properties),
    spans_max_received_at: chTimeOf(row.spansMaxReceivedAt),
    updated_at: chTimeOf(row.updatedAt ?? updatedAt),
    version,
    is_deleted: 0,
    _key: row.traceId,
  };
}

registerTelemetryTable({
  copy: tracesReader,
  chDay: "started_at",
  pgDays: (projectId, from, to) =>
    sql`select t.trace_id as row_key, (t.started_at at time zone 'UTC')::date as day
      from otel_trace_summaries t
      where t.project_id = ${projectId}::uuid
        and t.started_at >= ${from}::timestamptz and t.started_at < ${to}::timestamptz`,
  reconcile: true,
  // As `pruneExpiredTraceSummaries`: on the receipt time of the trace's newest span.
  retention: { column: "spans_max_received_at", days: () => spanRetentionDays() },
});

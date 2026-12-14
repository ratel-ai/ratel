import { spanRetentionDays } from "@/lib/jobs/retention";
import { type BuiltRow, chMapOf, chTimeOf, numericText } from "@/lib/platform/clickhouse/only";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/upkeep";
import type { OnlyWriter } from "@/lib/platform/clickhouse/write";
import type { otelTraceSummaries } from "@/lib/synthesis/traces/schema";

/**
 * The ClickHouse writer of trace summaries (`traces`), ADR-0025: ClickHouse is their only store.
 * Each recompute of a summary runs on a stage and writes the traces that changed
 * (`clickhouse-stage.ts`). `updated_at` is kept to the microsecond: alerts read it as `known_at`.
 */
export const tracesReader: OnlyWriter = { table: "traces", keyExpr: "trace_id" };

/** A trace summary as the sweep computes it: the columns of `otel_trace_summaries`. */
export type TraceSummaryRow = typeof otelTraceSummaries.$inferInsert;

/**
 * The `traces` row of a summary, built from its values (`platform/clickhouse/only.ts`). `updatedAt`
 * stands for the time of the write when the row has none.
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
  table: "traces",
  // On the receipt time of the trace's newest span, as the spans.
  retention: { column: "spans_max_received_at", days: () => spanRetentionDays() },
});

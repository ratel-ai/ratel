import { sql } from "drizzle-orm";
import { getConfig } from "@/config";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/backfill";
import {
  type CopyRow,
  chMap,
  chTime,
  keyList,
  type OutboxCopy,
  selectRows,
} from "@/lib/platform/clickhouse/write";

/**
 * The ClickHouse copy of `otel_trace_summaries` (to `traces`), ADR-0024. Each recompute of a
 * summary marks its trace (`recomputeTraceSummaries`), so the copy reads it again. `updated_at` is
 * the Postgres value, to the microsecond: alerts read it as `known_at`.
 */
export const tracesOutboxCopy: OutboxCopy = {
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

registerTelemetryTable({
  copy: tracesOutboxCopy,
  chDay: "started_at",
  pgDays: (projectId, from, to) =>
    sql`select t.trace_id as row_key, (t.started_at at time zone 'UTC')::date as day
      from otel_trace_summaries t
      where t.project_id = ${projectId}::uuid
        and t.started_at >= ${from}::timestamptz and t.started_at < ${to}::timestamptz`,
  reconcile: true,
  // As `pruneExpiredTraceSummaries`: on the receipt time of the trace's newest span.
  retention: { column: "spans_max_received_at", days: () => getConfig().otel.spanRetentionDays },
});

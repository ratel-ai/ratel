import { type SQL, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import type { NewOtelLog, NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { spanRetentionDays } from "@/lib/jobs/retention";
import { markAgentRunsReceivedBefore } from "@/lib/platform/clickhouse/agent-run-rollup";
import {
  type BuiltRow,
  chMapOf,
  chTimeOf,
  numericText,
  pgJsonText,
  pgJsonTextOrNull,
} from "@/lib/platform/clickhouse/only";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/upkeep";
import {
  type CopyRow,
  chTime,
  keyList,
  type OnlyWriter,
  type ReadDb,
  selectRows,
  type TableReader,
} from "@/lib/platform/clickhouse/write";

/**
 * The ClickHouse writes of spans and logs (ADR-0025): ClickHouse is their only store, so a write
 * site builds the row (`buildSpanRow`, `buildLogRow`) and writes it with `writeClickHouseRows`.
 * Model calls keep their Postgres rows (`events` + `event_metrics`) and a copy in `model_calls`,
 * read back with {@link modelCallsReader}.
 */

/** The writer of spans (`otel_spans` before ADR-0025), by span id. */
export const spansReader: OnlyWriter = {
  table: "spans",
  keyExpr: "id",
  sortKey: { day: "started_at", columns: ["trace_id", "span_id"] },
};

/** The writer of logs (`otel_logs` before ADR-0025), by log id. */
export const logsReader: OnlyWriter = {
  table: "logs",
  keyExpr: "id",
  sortKey: { day: "occurred_at", columns: ["trace_id", "id"] },
};

/**
 * The `spans` row of a span: same columns, defaults and text as the Postgres row gave
 * (`only-builders` integration test). `receivedAt` stands for the column's `now()` when the row
 * has none.
 */
export function buildSpanRow(
  row: NewOtelSpan & { projectId: string },
  version: number,
  receivedAt: Date,
): BuiltRow {
  const nullable = <T>(value: T | null | undefined): T | null => value ?? null;
  return {
    project_id: row.projectId,
    trace_id: row.traceId,
    span_id: row.spanId,
    id: row.id,
    parent_span_id: nullable(row.parentSpanId),
    event_id: nullable(row.eventId),
    source_id: nullable(row.sourceId),
    name: row.name,
    kind: row.kind,
    span_class: row.spanClass,
    started_at: chTimeOf(row.startedAt),
    ended_at: chTimeOf(row.endedAt),
    duration_ms: row.durationMs,
    ttft_ms: nullable(row.ttftMs),
    status_code: row.statusCode,
    status_message: nullable(row.statusMessage),
    service_name: nullable(row.serviceName),
    scope_name: nullable(row.scopeName),
    operation_name: nullable(row.operationName),
    provider_name: nullable(row.providerName),
    model: nullable(row.model),
    input_tokens: nullable(row.inputTokens),
    output_tokens: nullable(row.outputTokens),
    cached_tokens: nullable(row.cachedTokens),
    reasoning_tokens: nullable(row.reasoningTokens),
    cost_usd: numericText(row.costUsd, 6),
    search_origin: nullable(row.searchOrigin),
    search_target: nullable(row.searchTarget),
    search_query: nullable(row.searchQuery),
    search_top_k: nullable(row.searchTopK),
    search_hit_count: nullable(row.searchHitCount),
    experiment_name: nullable(row.experimentName),
    experiment_arm: nullable(row.experimentArm),
    experiment_role: nullable(row.experimentRole),
    experiment_attrs: pgJsonText(row.experimentAttrs ?? {}),
    attributes: chMapOf(row.attributes),
    attributes_json: pgJsonText(row.attributes),
    attrs_truncated: row.attrsTruncated ?? false,
    agent_key: nullable(row.agentKey),
    agent_source: nullable(row.agentSource),
    caller_agent_key: nullable(row.callerAgentKey),
    mcp_server: nullable(row.mcpServer),
    mcp_server_source: nullable(row.mcpServerSource),
    mcp_role: nullable(row.mcpRole),
    mcp_session_id: nullable(row.mcpSessionId),
    mcp_client: nullable(row.mcpClient),
    session_id: nullable(row.sessionId),
    session_key_rank: nullable(row.sessionKeyRank),
    end_user_id: nullable(row.endUserId),
    events: pgJsonTextOrNull(row.events),
    links: pgJsonTextOrNull(row.links),
    properties: chMapOf(row.properties),
    received_at: chTimeOf(row.receivedAt ?? receivedAt),
    version,
    is_deleted: 0,
    _key: row.id,
  };
}

/** The `logs` row of a log: as {@link buildSpanRow}, for `logs`. */
export function buildLogRow(
  row: NewOtelLog & { projectId: string },
  version: number,
  receivedAt: Date,
): BuiltRow {
  const nullable = <T>(value: T | null | undefined): T | null => value ?? null;
  return {
    project_id: row.projectId,
    occurred_at: chTimeOf(row.occurredAt),
    trace_id: row.traceId ?? "",
    id: row.id,
    span_id: nullable(row.spanId),
    event_name: row.eventName,
    event_id: nullable(row.eventId),
    source_id: nullable(row.sourceId),
    ingest_source: nullable(row.ingestSource),
    severity_number: row.severityNumber ?? 0,
    service_name: nullable(row.serviceName),
    scope_name: nullable(row.scopeName),
    body: row.body === undefined || row.body === null ? null : pgJsonText(row.body),
    experiment_name: nullable(row.experimentName),
    experiment_arm: nullable(row.experimentArm),
    experiment_role: nullable(row.experimentRole),
    experiment_selection_id: nullable(row.experimentSelectionId),
    experiment_attrs: pgJsonText(row.experimentAttrs ?? {}),
    attributes: chMapOf(row.attributes),
    attributes_json: pgJsonText(row.attributes),
    attrs_truncated: row.attrsTruncated ?? false,
    received_at: chTimeOf(row.receivedAt ?? receivedAt),
    version,
    is_deleted: 0,
    _key: row.id,
  };
}

/** A context source's tokens of the `event_metrics` row aliased `m`, 0 when it has none. */
function categoryTokens(name: string): SQL {
  return sql`coalesce((m.tokens_by_category ->> ${name})::float8, 0)`;
}

/**
 * Model calls (to `model_calls`): the `events` row joined to its `event_metrics` row, by
 * `events.id`. Ingest writes each event it stores and each late metric row; a change of either
 * writes the event. `dedupe_hash` is the call's identity, the event id when it has none.
 */
export const modelCallsReader: TableReader = {
  table: "model_calls",
  keyExpr: "id",
  read: (db: ReadDb, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select e.project_id::text as project_id, coalesce(e.dedupe_hash, e.id::text) as dedupe_hash,
          e.id::text as id, e.trace_id, e.span_id,
          ${chTime(sql`coalesce(m.event_time, e.occurred_at, e.received_at)`)} as occurred_at,
          ${chTime(sql`e.received_at`)} as received_at, e.provider, e.model, e.stream,
          e.finish_reason, coalesce(m.latency_ms, e.latency_ms) as latency_ms,
          coalesce(m.input_tokens, e.input_tokens) as input_tokens,
          coalesce(m.output_tokens, e.output_tokens) as output_tokens, e.cached_tokens,
          e.cache_write_tokens, e.reasoning_tokens,
          coalesce(m.cost_usd, e.cost_usd)::text as cost_usd,
          ${categoryTokens("skills")} as skills_tokens, ${categoryTokens("tools")} as tools_tokens,
          ${categoryTokens("history")} as history_tokens,
          ${categoryTokens("memory")} as memory_tokens,
          ${categoryTokens("user_input")} as user_input_tokens,
          coalesce(m.tools_total_count, 0) as tools_total_count,
          coalesce(m.tools_used_count, 0) as tools_used_count,
          ${version}::int8 as version, 0 as is_deleted, e.id::text as _key
        from events e
        left join event_metrics m on m.event_id = e.id
        where e.project_id = ${projectId}::uuid and e.id in ${keyList(keys, "uuid")}`,
    ),
};

/** A span's or a log's retention, by its receipt time. */
const spanDays = () => spanRetentionDays();
const logDays = () => getConfig().otel.logRetentionDays ?? spanRetentionDays();

registerTelemetryTable({
  table: "spans",
  retention: { column: "received_at", days: spanDays },
  // The rollup of `spans` (ADR-0029): the trace-days that lost an agent span are built again.
  afterRetention: markAgentRunsReceivedBefore,
});

registerTelemetryTable({
  table: "logs",
  retention: { column: "received_at", days: logDays },
});

registerTelemetryTable({ table: "model_calls" });

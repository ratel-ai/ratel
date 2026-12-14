import { type SQL, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import type { NewOtelLog, NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { spanRetentionDays } from "@/lib/jobs/retention";
import { markAgentRunsReceivedBefore } from "@/lib/platform/clickhouse/agent-run-rollup";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/backfill";
import {
  type BuiltRow,
  chMapOf,
  chTimeOf,
  numericText,
  pgJsonText,
  pgJsonTextOrNull,
} from "@/lib/platform/clickhouse/only";
import {
  type CopyRow,
  chMap,
  chTime,
  keyList,
  type ReadDb,
  selectRows,
  type TableReader,
} from "@/lib/platform/clickhouse/write";

/**
 * The ClickHouse readers of `otel_spans` (to `spans`), `otel_logs` (to `logs`) and model calls (to
 * `model_calls`), ADR-0025: ingest writes each row it stores with `writeClickHouse`, and so does
 * each change in place.
 */

/** The columns of a `spans` row, from the `otel_spans` row aliased `s`. */
function spanColumns(version: number): SQL {
  return sql`s.project_id::text as project_id, s.trace_id, s.span_id, s.id::text as id,
    s.parent_span_id, s.event_id, s.source_id, s.name, s.kind, s.span_class,
    ${chTime(sql`s.started_at`)} as started_at, ${chTime(sql`s.ended_at`)} as ended_at,
    s.duration_ms, s.ttft_ms, s.status_code, s.service_name, s.scope_name, s.operation_name,
    s.provider_name, s.model, s.input_tokens, s.output_tokens, s.cached_tokens, s.reasoning_tokens,
    s.cost_usd::text as cost_usd, s.search_origin, s.search_target, s.search_query, s.search_top_k,
    s.search_hit_count, s.experiment_name, s.experiment_arm, s.experiment_role,
    s.experiment_attrs::text as experiment_attrs, ${chMap(sql`s.attributes`)} as attributes,
    s.attributes::text as attributes_json, s.attrs_truncated, s.agent_key, s.agent_source,
    s.caller_agent_key, s.mcp_server, s.mcp_server_source, s.mcp_role, s.mcp_session_id,
    s.mcp_client, s.session_id, s.session_key_rank, s.end_user_id, s.events::text as events, s.links::text as links,
    ${chMap(sql`s.properties`)} as properties, ${chTime(sql`s.received_at`)} as received_at,
    ${version}::int8 as version, 0 as is_deleted,
    s.id::text as _key`;
}

/** The columns of a `logs` row, from the `otel_logs` row aliased `l`. */
function logColumns(version: number): SQL {
  return sql`l.project_id::text as project_id, ${chTime(sql`l.occurred_at`)} as occurred_at,
    coalesce(l.trace_id, '') as trace_id, l.id::text as id, l.span_id, l.event_name, l.event_id,
    l.source_id, l.ingest_source, l.severity_number, l.service_name, l.scope_name,
    l.body::text as body, l.experiment_name, l.experiment_arm, l.experiment_role,
    l.experiment_selection_id, l.experiment_attrs::text as experiment_attrs,
    ${chMap(sql`l.attributes`)} as attributes, l.attributes::text as attributes_json,
    l.attrs_truncated,
    ${chTime(sql`l.received_at`)} as received_at, ${version}::int8 as version, 0 as is_deleted,
    l.id::text as _key`;
}

/** Spans, by `otel_spans.id`. */
export const spansReader: TableReader = {
  table: "spans",
  keyExpr: "id",
  sortKey: { day: "started_at", columns: ["trace_id", "span_id"] },
  read: (db: ReadDb, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select ${spanColumns(version)} from otel_spans s
        where s.project_id = ${projectId}::uuid and s.id in ${keyList(keys, "uuid")}`,
    ),
};

/** Logs, by `otel_logs.id`. */
export const logsReader: TableReader = {
  table: "logs",
  keyExpr: "id",
  sortKey: { day: "occurred_at", columns: ["trace_id", "id"] },
  read: (db: ReadDb, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select ${logColumns(version)} from otel_logs l
        where l.project_id = ${projectId}::uuid and l.id in ${keyList(keys, "uuid")}`,
    ),
};

/**
 * The `spans` row of a span as Postgres would store it, without a Postgres read: the builder of
 * the setting `telemetry.clickhouse.only` (`platform/clickhouse/only.ts`). Same columns, same
 * defaults and same text as {@link spansReader} gives for the stored row (`only-builders`
 * integration test). `receivedAt` stands for the column's `now()` when the row has none.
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

/** The `logs` row of a log as Postgres would store it: as {@link buildSpanRow}, for `logs`. */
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

/** A span's or a log's retention: its receipt time, as the Postgres prunes (`synthesis/traces`). */
const spanDays = () => spanRetentionDays();
const logDays = () => getConfig().otel.logRetentionDays ?? spanRetentionDays();

/**
 * The rows of a project whose `time` (of alias `a`) is in `[from, to)`, by UTC day, with the time
 * each was received (`received`, the reconcile's cutoff column).
 */
function inDays(
  a: string,
  key: string,
  time: string,
  received: string,
  from: string,
  to: string,
  more = sql``,
): SQL {
  const t = sql.raw(time);
  return sql`select ${sql.raw(key)} as row_key, ((${t}) at time zone 'UTC')::date as day,
      ${sql.raw(received)} as received
    from ${sql.raw(a)} where ${t} >= ${from}::timestamptz and ${t} < ${to}::timestamptz ${more}`;
}

/** The UTC day of the project's first row whose `time` (of alias `a`) is in `[from, to)`. */
function nextDay(a: string, time: string, from: string, to: string, more: SQL): SQL {
  const t = sql.raw(time);
  return sql`select ((min(${t})) at time zone 'UTC')::date::text as day
    from ${sql.raw(a)} where ${t} >= ${from}::timestamptz and ${t} < ${to}::timestamptz ${more}`;
}

registerTelemetryTable({
  copy: spansReader,
  chDay: "started_at",
  pgDays: (projectId, from, to) =>
    inDays(
      "otel_spans s",
      "s.id::text",
      "s.started_at",
      "s.received_at",
      from,
      to,
      sql`and s.project_id = ${projectId}::uuid`,
    ),
  pgNextDay: (projectId, from, to) =>
    nextDay("otel_spans s", "s.started_at", from, to, sql`and s.project_id = ${projectId}::uuid`),
  reconcile: true,
  receivedColumn: "received_at",
  retention: { column: "received_at", days: spanDays },
  // The rollup of `spans` (ADR-0029): the trace-days that lost an agent span are built again.
  afterRetention: markAgentRunsReceivedBefore,
});

registerTelemetryTable({
  copy: logsReader,
  chDay: "occurred_at",
  pgDays: (projectId, from, to) =>
    inDays(
      "otel_logs l",
      "l.id::text",
      "l.occurred_at",
      "l.received_at",
      from,
      to,
      sql`and l.project_id = ${projectId}::uuid`,
    ),
  pgNextDay: (projectId, from, to) =>
    nextDay("otel_logs l", "l.occurred_at", from, to, sql`and l.project_id = ${projectId}::uuid`),
  reconcile: true,
  receivedColumn: "received_at",
  retention: { column: "received_at", days: logDays },
});

registerTelemetryTable({
  copy: modelCallsReader,
  chDay: "occurred_at",
  // The day of the time the copy writes (`modelCallsReader`): the metrics' event time first. A
  // call whose event time is past midnight of its event is on the next day in ClickHouse.
  pgDays: (projectId, from, to) =>
    inDays(
      "events e left join event_metrics m on m.event_id = e.id",
      "e.id::text",
      "coalesce(m.event_time, e.occurred_at, e.received_at)",
      "e.received_at",
      from,
      to,
      sql`and e.project_id = ${projectId}::uuid`,
    ),
  reconcile: true,
  receivedColumn: "received_at",
});

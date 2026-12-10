import { type SQL, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import type { CopyCursor } from "@/lib/jobs/telemetry-outbox/outbox";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/backfill";
import {
  type CopyDb,
  type CopyRow,
  type CursorCopy,
  chMap,
  chTime,
  keyList,
  type OutboxCopy,
  selectRows,
} from "@/lib/platform/clickhouse/write";

/**
 * The ClickHouse copies of `otel_spans` (to `spans`) and `otel_logs` (to `logs`), ADR-0024. New
 * rows come by the `(received_at, id)` cursor; a row changed in place without a new
 * `received_at` is marked with `markChanged` and comes by the outbox.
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
    s.session_id, s.end_user_id, s.events::text as events, s.links::text as links,
    ${chMap(sql`s.properties`)} as properties, ${chTime(sql`s.received_at`)} as received_at,
    ${version}::int8 as version, 0 as is_deleted,
    s.id::text as _key, s.received_at::text as _received_at, s.id::text as _row_id`;
}

/** The columns of a `logs` row, from the `otel_logs` row aliased `l`. */
function logColumns(version: number): SQL {
  return sql`l.project_id::text as project_id, ${chTime(sql`l.occurred_at`)} as occurred_at,
    coalesce(l.trace_id, '') as trace_id, l.id::text as id, l.span_id, l.event_name, l.event_id,
    l.source_id, l.ingest_source, l.severity_number, l.service_name, l.scope_name,
    l.body::text as body, l.experiment_name, l.experiment_arm, l.experiment_role,
    l.experiment_selection_id, l.experiment_attrs::text as experiment_attrs,
    ${chMap(sql`l.attributes`)} as attributes, l.attrs_truncated,
    ${chTime(sql`l.received_at`)} as received_at, ${version}::int8 as version, 0 as is_deleted,
    l.id::text as _key, l.received_at::text as _received_at, l.id::text as _row_id`;
}

function afterCursor(alias: string, cursor: CopyCursor, before: SQL): SQL {
  const a = sql.raw(alias);
  return sql`(${a}.received_at, ${a}.id) > (${cursor.receivedAt}::timestamptz, ${cursor.rowId}::uuid)
    and ${a}.received_at < ${before}
    order by ${a}.received_at, ${a}.id`;
}

/** New spans, by the cursor over `otel_spans_received_at_idx`. */
export const spansCursorCopy: CursorCopy = {
  step: "spans",
  table: "spans",
  source: "otel_spans",
  readAfter: (db, cursor, before, limit, version) =>
    selectRows<CopyRow>(
      db,
      sql`select ${spanColumns(version)} from otel_spans s
        where ${afterCursor("s", cursor, before)} limit ${limit}`,
    ),
};

/** Spans changed in place (a backfill of a column), by `otel_spans.id`. */
export const spansOutboxCopy: OutboxCopy = {
  table: "spans",
  keyExpr: "id",
  movedColumn: "started_at",
  read: (db: CopyDb, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select ${spanColumns(version)} from otel_spans s
        where s.project_id = ${projectId}::uuid and s.id in ${keyList(keys, "uuid")}`,
    ),
};

/** New logs, by the cursor over `otel_logs_received_at_idx`. */
export const logsCursorCopy: CursorCopy = {
  step: "logs",
  table: "logs",
  source: "otel_logs",
  readAfter: (db, cursor, before, limit, version) =>
    selectRows<CopyRow>(
      db,
      sql`select ${logColumns(version)} from otel_logs l
        where ${afterCursor("l", cursor, before)} limit ${limit}`,
    ),
};

/** Logs changed in place, by `otel_logs.id`. */
export const logsOutboxCopy: OutboxCopy = {
  table: "logs",
  keyExpr: "id",
  movedColumn: "occurred_at",
  read: (db: CopyDb, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select ${logColumns(version)} from otel_logs l
        where l.project_id = ${projectId}::uuid and l.id in ${keyList(keys, "uuid")}`,
    ),
};

/** A context source's tokens of the `event_metrics` row aliased `m`, 0 when it has none. */
function categoryTokens(name: string): SQL {
  return sql`coalesce((m.tokens_by_category ->> ${name})::float8, 0)`;
}

/**
 * Model calls (to `model_calls`): the `events` row joined to its `event_metrics` row, by
 * `events.id`. Ingest marks each event it stores and each late metric row; a change of either
 * marks the event. `dedupe_hash` is the call's identity, the event id when it has none.
 */
export const modelCallsOutboxCopy: OutboxCopy = {
  table: "model_calls",
  keyExpr: "id",
  read: (db: CopyDb, projectId, keys, version) =>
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
const spanDays = () => getConfig().otel.spanRetentionDays;
const logDays = () => getConfig().otel.logRetentionDays ?? getConfig().otel.spanRetentionDays;

/** The rows of a project whose time `column` (of alias `a`) is in `[from, to)`, by UTC day. */
function inDays(a: string, key: string, time: string, from: string, to: string, more = sql``): SQL {
  const t = sql.raw(time);
  return sql`select ${sql.raw(key)} as row_key, ((${t}) at time zone 'UTC')::date as day
    from ${sql.raw(a)} where ${t} >= ${from}::timestamptz and ${t} < ${to}::timestamptz ${more}`;
}

registerTelemetryTable({
  copy: spansOutboxCopy,
  chDay: "started_at",
  pgDays: (projectId, from, to) =>
    inDays(
      "otel_spans s",
      "s.id::text",
      "s.started_at",
      from,
      to,
      sql`and s.project_id = ${projectId}::uuid`,
    ),
  reconcile: true,
  retention: { column: "received_at", days: spanDays },
});

registerTelemetryTable({
  copy: logsOutboxCopy,
  chDay: "occurred_at",
  pgDays: (projectId, from, to) =>
    inDays(
      "otel_logs l",
      "l.id::text",
      "l.occurred_at",
      from,
      to,
      sql`and l.project_id = ${projectId}::uuid`,
    ),
  reconcile: true,
  retention: { column: "received_at", days: logDays },
});

registerTelemetryTable({
  copy: modelCallsOutboxCopy,
  chDay: "occurred_at",
  pgDays: (projectId, from, to) =>
    inDays(
      "events e",
      "e.id::text",
      "coalesce(e.occurred_at, e.received_at)",
      from,
      to,
      sql`and e.project_id = ${projectId}::uuid`,
    ),
  reconcile: true,
});

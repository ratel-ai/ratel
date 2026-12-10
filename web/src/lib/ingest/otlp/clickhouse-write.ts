import { type SQL, sql } from "drizzle-orm";
import type { CopyCursor } from "@/lib/jobs/telemetry-outbox/outbox";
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
  read: (db: CopyDb, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select ${logColumns(version)} from otel_logs l
        where l.project_id = ${projectId}::uuid and l.id in ${keyList(keys, "uuid")}`,
    ),
};

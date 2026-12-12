import { sql } from "drizzle-orm";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/backfill";
import {
  type ChangedRow,
  type CopyRow,
  chTime,
  keyList,
  type ReadDb,
  selectRows,
  type TableReader,
  writeClickHouse,
} from "@/lib/platform/clickhouse/write";
import { RUNTIME_EVENT_RETENTION_DAYS } from "./maintenance";

/**
 * The ClickHouse copy of tool calls (to `tool_calls`), ADR-0025: the `trace_events` rows of type
 * `invoke_end` and `invoke_error` that name a tool, as the RQL view `tool_calls` gives them
 * (migration 0123). Consolidation writes each tool call it stores, rewrites or deletes.
 */

export const TOOL_CALL_TYPES = ["invoke_end", "invoke_error"] as const;

/** A `trace_events` row as far as the copy needs it. */
export type TraceEventKey = { id: string; type: string | null; toolId: string | null };

/**
 * Writes to ClickHouse the rows of `rows` that are tool calls, or were (a deleted or rewritten row:
 * `always`), by `writeClickHouse`.
 */
export async function writeToolCallsToClickHouse(
  db: ReadDb,
  projectId: string,
  rows: readonly TraceEventKey[],
  options: { always?: boolean } = {},
): Promise<void> {
  const changed: ChangedRow[] = rows
    .filter(
      (row) =>
        options.always ||
        ((TOOL_CALL_TYPES as readonly (string | null)[]).includes(row.type) && row.toolId != null),
    )
    .map((row) => ({ projectId, key: row.id }));
  await writeClickHouse(db, toolCallsReader, changed);
}

export const toolCallsReader: TableReader = {
  table: "tool_calls",
  keyExpr: "id",
  read: (db, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select e.project_id::text as project_id, e.id::text as id, e.tool_id as tool,
          case e.type when 'invoke_error' then 'error' else 'ok' end as status,
          e.took_ms as duration_ms,
          ${chTime(sql`coalesce(e.occurred_at, e.received_at)`)} as occurred_at,
          ${chTime(sql`e.received_at`)} as received_at,
          case when e.ingest_source = 'runtime' then 'sdk' else 'otlp' end as source,
          e.trace_id, e.span_id, e.server as mcp_server, e.session_id, e.end_user_id,
          e.environment, e.error_message, ${version}::int8 as version, 0 as is_deleted,
          e.id::text as _key
        from trace_events e
        where e.project_id = ${projectId}::uuid and e.id in ${keyList(keys, "uuid")}
          and e.type in ('invoke_end', 'invoke_error') and e.tool_id is not null`,
    ),
};

registerTelemetryTable({
  copy: toolCallsReader,
  chDay: "occurred_at",
  pgDays: (projectId, from, to) =>
    sql`select e.id::text as row_key,
        (coalesce(e.occurred_at, e.received_at) at time zone 'UTC')::date as day,
        e.received_at as received
      from trace_events e
      where e.project_id = ${projectId}::uuid and e.type in ('invoke_end', 'invoke_error')
        and e.tool_id is not null
        and coalesce(e.occurred_at, e.received_at) >= ${from}::timestamptz
        and coalesce(e.occurred_at, e.received_at) < ${to}::timestamptz`,
  reconcile: true,
  receivedColumn: "received_at",
  // Postgres prunes only the SDK's own events (`pruneExpiredRuntimeEvents`).
  retention: {
    column: "received_at",
    days: () => RUNTIME_EVENT_RETENTION_DAYS,
    where: "source = 'sdk'",
  },
});

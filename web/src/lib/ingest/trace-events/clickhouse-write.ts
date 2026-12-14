import { type SQL, sql } from "drizzle-orm";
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
 * The ClickHouse copies of the trace events (ADR-0025, migrations 0007 and 0013):
 * - `trace_events`: every `trace_events` row, its payload as JSON text;
 * - `trace_event_hits`: every `trace_event_hits` row, with its event's time;
 * - `tool_calls`: the rows of type `invoke_end` and `invoke_error` that name a tool, as the RQL
 *   view `tool_calls` gives them (migration 0123).
 * Each is keyed by the event id; a hits write syncs all the hits of an event. A deleted event
 * deletes its hits and its tool call in ClickHouse too (`cascade`), as Postgres's foreign key does.
 */

export const TOOL_CALL_TYPES = ["invoke_end", "invoke_error"] as const;
/** The event types that have hits (`parse.ts`): a `gateway_search` holds a count only. */
export const HIT_TYPES = ["search", "skill_search"] as const;

/** A `trace_events` row as far as the copy needs it. */
export type TraceEventKey = { id: string; type: string | null; toolId: string | null };

/**
 * Writes these `trace_events` rows to ClickHouse, by `writeClickHouse`: the event, its hits and its
 * tool call. Call it after the rows and their hits are stored, or deleted. Only the events that can
 * have hits or be a tool call write those tables, unless `always` (a deleted or rewritten row, whose
 * old type may differ).
 */
export async function writeTraceEventsToClickHouse(
  db: ReadDb,
  projectId: string,
  rows: readonly TraceEventKey[],
  options: { always?: boolean } = {},
): Promise<void> {
  const keys = (filter: (row: TraceEventKey) => boolean): ChangedRow[] =>
    rows.filter((row) => options.always || filter(row)).map((row) => ({ projectId, key: row.id }));
  await writeClickHouse(
    db,
    traceEventsReader,
    keys(() => true),
  );
  await writeClickHouse(
    db,
    traceEventHitsReader,
    keys((row) => (HIT_TYPES as readonly (string | null)[]).includes(row.type)),
  );
  await writeClickHouse(
    db,
    toolCallsReader,
    keys(
      (row) =>
        (TOOL_CALL_TYPES as readonly (string | null)[]).includes(row.type) && row.toolId != null,
    ),
  );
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

/**
 * Every column of `trace_events`. A deleted event takes its hits and its tool call with it, so a
 * write site that deletes events writes this reader only (`executeAndWrite`).
 */
export const traceEventsReader: TableReader = {
  table: "trace_events",
  keyExpr: "id",
  read: (db, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select e.project_id::text as project_id, e.id::text as id, e.type, e.schema_version,
          e.session_id,
          case when e.occurred_at is null then null else ${chTime(sql`e.occurred_at`)} end
            as occurred_at,
          ${chTime(sql`e.received_at`)} as received_at,
          ${chTime(sql`coalesce(e.occurred_at, e.received_at)`)} as event_time,
          e.ingest_source, e.client_event_id, e.event_id, e.source_id, e.invocation_id,
          e.trace_id, e.span_id, e.turn_id, e.tool_id, e.skill_id, e.query, e.origin, e.took_ms,
          e.error_message, e.top_k, e.hit_count, e.server, e.search_id, e.correlation_id,
          e.catalog_version, e.harness, e.environment, e.end_user_id, e.input_tokens,
          e.output_tokens, e.cost_usd::text as cost_usd, e.payload::text as payload,
          ${version}::int8 as version, 0 as is_deleted, e.id::text as _key
        from trace_events e
        where e.project_id = ${projectId}::uuid and e.id in ${keyList(keys, "uuid")}`,
    ),
  cascade: [
    { table: "trace_event_hits", column: "trace_event_id" },
    { table: "tool_calls", column: "id" },
  ],
};

/** The hits of these events: a key is the event id, and names all its hits. */
export const traceEventHitsReader: TableReader = {
  table: "trace_event_hits",
  keyExpr: "trace_event_id",
  read: (db, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select h.project_id::text as project_id, h.trace_event_id::text as trace_event_id,
          h.rank, h.id::text as id, h.end_user_id, h.target_type, h.target_id, h.score,
          ${chTime(sql`coalesce(e.occurred_at, e.received_at)`)} as event_time,
          ${chTime(sql`e.received_at`)} as received_at, e.ingest_source,
          ${version}::int8 as version, 0 as is_deleted, h.trace_event_id::text as _key
        from trace_event_hits h
        join trace_events e on e.id = h.trace_event_id
        where h.project_id = ${projectId}::uuid
          and h.trace_event_id in ${keyList(keys, "uuid")}`,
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

const EVENT_TIME = sql`coalesce(e.occurred_at, e.received_at)`;

/**
 * The project's events with their time in `[from, to)` and `more`, one branch per ingest source:
 * each branch is a range scan of `trace_events_project_ingest_time_idx`, where one statement for
 * all sources would read every event of the project.
 */
function eventsBySource(
  select: SQL,
  projectId: string,
  from: string,
  to: string,
  more = sql``,
): SQL {
  const branch = (source: SQL) =>
    sql`(${select} from trace_events e
      where e.project_id = ${projectId}::uuid and ${source}
        and ${EVENT_TIME} >= ${from}::timestamptz and ${EVENT_TIME} < ${to}::timestamptz ${more})`;
  return sql`${branch(sql`e.ingest_source = 'runtime'`)} union all
    ${branch(sql`e.ingest_source = 'otlp'`)} union all
    ${branch(sql`(e.ingest_source is null or e.ingest_source not in ('runtime', 'otlp'))`)}`;
}

registerTelemetryTable({
  copy: traceEventsReader,
  chDay: "event_time",
  pgDays: (projectId, from, to) =>
    eventsBySource(
      sql`select e.id::text as row_key, (${EVENT_TIME} at time zone 'UTC')::date as day,
        e.received_at as received`,
      projectId,
      from,
      to,
    ),
  pgNextDay: (projectId, from, to) =>
    sql`select ((min(d.t)) at time zone 'UTC')::date::text as day
      from (${eventsBySource(sql`select min(${EVENT_TIME}) as t`, projectId, from, to)}) as d`,
  reconcile: true,
  receivedColumn: "received_at",
  retention: {
    column: "received_at",
    days: () => RUNTIME_EVENT_RETENTION_DAYS,
    where: "ingest_source = 'runtime'",
  },
});

registerTelemetryTable({
  copy: traceEventHitsReader,
  chDay: "event_time",
  // The searches of the day (`trace_events_project_type_time_idx`), then their hits.
  pgDays: (projectId, from, to) =>
    sql`select h.trace_event_id::text as row_key, (${EVENT_TIME} at time zone 'UTC')::date as day,
        e.received_at as received
      from trace_events e
      join trace_event_hits h on h.trace_event_id = e.id
      where e.project_id = ${projectId}::uuid and e.type in ('search', 'skill_search')
        and ${EVENT_TIME} >= ${from}::timestamptz and ${EVENT_TIME} < ${to}::timestamptz`,
  reconcile: true,
  receivedColumn: "received_at",
  retention: {
    column: "received_at",
    days: () => RUNTIME_EVENT_RETENTION_DAYS,
    where: "ingest_source = 'runtime'",
  },
});

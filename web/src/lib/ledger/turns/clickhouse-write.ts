import { sql } from "drizzle-orm";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/backfill";
import { onlyClient, onlyReadClient } from "@/lib/platform/clickhouse/only";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import {
  type CopyRow,
  chTime,
  keyList,
  type ReadDb,
  selectRows,
  type TableReader,
  writeClickHouse,
  writeClickHouseWhere,
} from "@/lib/platform/clickhouse/write";
import { chEventsOfTraces, chTracesOfEvents } from "./clickhouse-reads";

/**
 * The ClickHouse copy of each trace's task list (to `trace_tasks`), ADR-0025. Turns and steps are
 * not copied: a change of a trace's turns or steps writes the trace, and the reader computes its
 * tasks with the SQL of the RQL column `tasks` (migration 0123). A trace with no task left is
 * deleted.
 */

/**
 * Writes to ClickHouse the task lists of the traces of these turns: the trace of an OTLP turn
 * (`otlp:<trace id>`) and the traces of its steps' events. Call it before a delete of turns or
 * steps (it finds their traces at once) and after a write of them; inside `withClickHouseWrites`
 * the write itself waits for the commit.
 */
export async function writeTurnTracesToClickHouse(
  db: ReadDb,
  projectId: string,
  turnIds: readonly string[],
): Promise<void> {
  if (turnIds.length === 0) return;
  const ids = keyList(turnIds, "uuid");
  // ClickHouse is the only store of the events (`telemetry.clickhouse.only`): the traces of the
  // steps' events come from there. Read now, before a delete of the steps.
  const client = await onlyReadClient();
  if (client) {
    const turns = await selectRows<{ trace_id: string }>(
      db,
      sql`select substr(tt.turn_key, 6) as trace_id from trace_turns tt
        where tt.project_id = ${projectId}::uuid and tt.id in ${ids} and tt.turn_key like 'otlp:%'`,
    );
    const steps = await selectRows<{ id: string }>(
      db,
      sql`select distinct st.trace_event_id::text as id from trace_turn_steps st
        where st.project_id = ${projectId}::uuid and st.turn_id in ${ids}
          and st.trace_event_id is not null`,
    );
    const traces = await chTracesOfEvents(
      client,
      projectId,
      steps.map((step) => step.id),
    );
    const keys = new Set([...turns.map((turn) => turn.trace_id), ...traces.values()]);
    await writeClickHouse(
      db,
      traceTasksReader,
      [...keys].map((key) => ({ projectId, key })),
    );
    return;
  }
  await writeClickHouseWhere(
    db,
    traceTasksReader,
    sql`select tt.project_id, substr(tt.turn_key, 6) from trace_turns tt
      where tt.project_id = ${projectId}::uuid and tt.id in ${ids} and tt.turn_key like 'otlp:%'
      union
      select e.project_id, e.trace_id from trace_turn_steps st
      join trace_events e on e.project_id = st.project_id and e.id = st.trace_event_id
      where st.project_id = ${projectId}::uuid and st.turn_id in ${ids} and e.trace_id is not null`,
  );
}

export const traceTasksReader: TableReader = {
  table: "trace_tasks",
  keyExpr: "trace_id",
  read: async (db, projectId, keys, version) => {
    if (await onlyReadClient()) return readTasksWithClickHouse(db, projectId, keys, version);
    const rows = await selectRows<CopyRow & { tasks: string[] }>(
      db,
      sql`select ${projectId}::text as project_id, k.trace_id,
          array(
            select x.workflow_id from (
              select tt.workflow_id from trace_turns tt
              where tt.project_id = ${projectId}::uuid and tt.turn_key = 'otlp:' || k.trace_id
                and tt.workflow_id is not null
              union
              select tt.workflow_id from trace_events e
              join trace_turn_steps st on st.project_id = e.project_id and st.trace_event_id = e.id
              join trace_turns tt on tt.project_id = st.project_id and tt.id = st.turn_id
              where e.project_id = ${projectId}::uuid and e.trace_id = k.trace_id
                and tt.workflow_id is not null
            ) x order by x.workflow_id
          )::text[] as tasks,
          ${chTime(sql`coalesce(
            (select t.started_at from otel_trace_summaries t
              where t.project_id = ${projectId}::uuid and t.trace_id = k.trace_id),
            (select min(coalesce(e.occurred_at, e.received_at)) from trace_events e
              where e.project_id = ${projectId}::uuid and e.trace_id = k.trace_id),
            now())`)} as trace_started_at,
          ${chTime(sql`now()`)} as updated_at, ${version}::int8 as version, 0 as is_deleted,
          k.trace_id as _key
        from ${keyList(keys)} as k (trace_id)`,
    );
    // A trace with no task has no row: the copy deletes it.
    return rows.filter((row) => row.tasks.length > 0);
  },
};

/**
 * `traceTasksReader.read` with the events and the summaries in ClickHouse alone: the events of each
 * trace and its start come from ClickHouse (`traces`, else the first event), the turns and their
 * steps from Postgres. The same rows.
 */
async function readTasksWithClickHouse(
  db: ReadDb,
  projectId: string,
  keys: readonly string[],
  version: number,
): Promise<CopyRow[]> {
  const client = await onlyClient();
  const events = await chEventsOfTraces(client, projectId, keys);
  const starts = await chRows<{ traceId: string; startedAt: string }>(
    client,
    ch`SELECT trace_id AS traceId, toString(started_at) AS startedAt FROM traces FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...keys]}`,
  );
  const startOf = new Map(starts.map((row) => [row.traceId, row.startedAt]));
  for (const event of events) {
    const first = startOf.get(`event:${event.traceId}`);
    if (!first || event.eventTime < first) startOf.set(`event:${event.traceId}`, event.eventTime);
  }
  const rows = await selectRows<CopyRow & { tasks: string[] }>(
    db,
    sql`with ev (trace_id, event_id) as (
        select e.trace_id, e.event_id::uuid
        from jsonb_to_recordset(${JSON.stringify(
          events.map((event) => ({ trace_id: event.traceId, event_id: event.id })),
        )}::jsonb) as e (trace_id text, event_id text)
      )
      select ${projectId}::text as project_id, k.trace_id,
        array(
          select x.workflow_id from (
            select tt.workflow_id from trace_turns tt
            where tt.project_id = ${projectId}::uuid and tt.turn_key = 'otlp:' || k.trace_id
              and tt.workflow_id is not null
            union
            select tt.workflow_id from ev
            join trace_turn_steps st on st.project_id = ${projectId}::uuid
              and st.trace_event_id = ev.event_id
            join trace_turns tt on tt.project_id = st.project_id and tt.id = st.turn_id
            where ev.trace_id = k.trace_id and tt.workflow_id is not null
          ) x order by x.workflow_id
        )::text[] as tasks,
        ${chTime(sql`now()`)} as updated_at, ${version}::int8 as version, 0 as is_deleted,
        k.trace_id as _key
      from ${keyList(keys)} as k (trace_id)`,
  );
  const now = rows[0]?.updated_at;
  return rows
    .filter((row) => row.tasks.length > 0)
    .map((row) => ({
      ...row,
      trace_started_at:
        startOf.get(row._key) ?? startOf.get(`event:${row._key}`) ?? (now as string),
    }));
}

registerTelemetryTable({
  copy: traceTasksReader,
  chDay: "trace_started_at",
  // The traces that may have tasks that day: those that started then, and the OTLP turns with a task.
  pgDays: (projectId, from, to) =>
    sql`select t.trace_id as row_key, (t.started_at at time zone 'UTC')::date as day
      from otel_trace_summaries t
      where t.project_id = ${projectId}::uuid
        and t.started_at >= ${from}::timestamptz and t.started_at < ${to}::timestamptz
      union
      select substr(tt.turn_key, 6), (tt.started_at at time zone 'UTC')::date
      from trace_turns tt
      where tt.project_id = ${projectId}::uuid and tt.turn_key like 'otlp:%'
        and tt.workflow_id is not null
        and tt.started_at >= ${from}::timestamptz and tt.started_at < ${to}::timestamptz`,
  // A task list is derived: its rows are not rows of a Postgres table to count.
  reconcile: false,
});

import { sql } from "drizzle-orm";
import { type MarkDb, markChangedWhere } from "@/lib/jobs/telemetry-outbox/outbox";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/backfill";
import {
  type CopyRow,
  chTime,
  keyList,
  type OutboxCopy,
  selectRows,
} from "@/lib/platform/clickhouse/write";

/**
 * The ClickHouse copy of each trace's task list (to `trace_tasks`), ADR-0024. Turns and steps are
 * not copied: a change of a trace's turns or steps marks the trace, and the copy computes its
 * tasks with the SQL of the RQL column `tasks` (migration 0123). A trace with no task left is
 * deleted.
 */

/**
 * Marks the traces of these turns: the trace of an OTLP turn (`otlp:<trace id>`) and the traces of
 * its steps' events. Call it before a delete of turns or steps and after a write of them.
 */
export async function markTurnTracesChanged(
  db: MarkDb,
  projectId: string,
  turnIds: readonly string[],
): Promise<void> {
  if (turnIds.length === 0) return;
  const ids = keyList(turnIds, "uuid");
  await markChangedWhere(
    db,
    "trace_tasks",
    sql`select tt.project_id, substr(tt.turn_key, 6) from trace_turns tt
      where tt.project_id = ${projectId}::uuid and tt.id in ${ids} and tt.turn_key like 'otlp:%'
      union
      select e.project_id, e.trace_id from trace_turn_steps st
      join trace_events e on e.project_id = st.project_id and e.id = st.trace_event_id
      where st.project_id = ${projectId}::uuid and st.turn_id in ${ids} and e.trace_id is not null`,
  );
}

export const traceTasksOutboxCopy: OutboxCopy = {
  table: "trace_tasks",
  keyExpr: "trace_id",
  read: async (db, projectId, keys, version) => {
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

registerTelemetryTable({
  copy: traceTasksOutboxCopy,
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

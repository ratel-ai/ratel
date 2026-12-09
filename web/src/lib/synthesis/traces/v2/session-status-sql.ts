import { type SQL, sql } from "drizzle-orm";

/**
 * A session's failure by its last run (RAT-2125), under the `unifiedRunStatus` switch: a session
 * failed when its last run (the latest-starting trace of its turns) failed by the shared
 * failed-run rule (`otel_trace_summaries.run_failed`: root span or last model call failed). One
 * failed step or one failed earlier run the agent recovered from does not fail it. A session with
 * no summarized trace reads its last turn: failed when that turn has an error step.
 *
 * Off the switch, a session failed when any turn has an error step or any span of its traces
 * failed; the callers keep that rule as it was.
 */

/** A trace summary row (`alias`) says its run failed; a row from before 0126 reads its root span. */
export function runFailedSql(alias: string): SQL<boolean> {
  const s = sql.raw(alias);
  return sql<boolean>`coalesce(${s}.run_failed, ${s}.root_error, false)`;
}

/**
 * `<name> (session_id, failed)`: per session in `sessionTraces` (a relation with `session_id` and
 * `trace_id`), whether its latest-starting summarized trace failed. A session whose traces have
 * no summary has no row.
 */
export function lastRunCte(name: string, projectId: string, sessionTraces: string): SQL {
  return sql`${sql.raw(name)} as (
      select distinct on (r.session_id) r.session_id, ${runFailedSql("s")} as failed
      from ${sql.raw(sessionTraces)} r
      join otel_trace_summaries s on s.project_id = ${projectId} and s.trace_id = r.trace_id
      order by r.session_id, s.started_at desc, s.trace_id desc
    )`;
}

/**
 * In a query grouped by session over turns (`turns`), the session's failure: its last run
 * (`lastRun`, left-joined, one row per session) when it has one, else its last turn's error steps.
 */
export function sessionFailedByLastRunSql(turns: string, lastRun: string): SQL<boolean> {
  const t = sql.raw(turns);
  const l = sql.raw(lastRun);
  return sql<boolean>`coalesce(bool_or(${l}.failed), (array_agg(${t}.error_count > 0 order by ${t}.ended_at desc, ${t}.id desc))[1], false)`;
}

/**
 * `failed_sessions (session_id)` over the whole project, for the Failed filter: the sessions
 * whose last run failed, plus those with no summarized trace whose last turn has an error step.
 * A turn's traces are its `otlp:` key's and those its steps' events carry, as the list reads them.
 */
export function failedSessionsByLastRunCte(projectId: string, otlpKey: string): SQL {
  return sql`with session_traces_all as (
      select f.session_id, substr(f.turn_key, ${otlpKey.length + 1}) as trace_id from trace_turns f
      where f.project_id = ${projectId} and f.turn_key like ${`${otlpKey}%`}
      union
      select f.session_id, e.trace_id from trace_turns f
      join trace_turn_steps st on st.project_id = f.project_id and st.turn_id = f.id
      join trace_events e on e.project_id = st.project_id and e.id = st.trace_event_id
      where f.project_id = ${projectId} and e.trace_id is not null
    ),
    ${lastRunCte("last_runs_all", projectId, "session_traces_all")},
    failed_sessions as (
      select l.session_id from last_runs_all l where l.failed
      union
      select h.session_id from (
        select distinct on (t.session_id) t.session_id, t.error_count from trace_turns t
        where t.project_id = ${projectId}
        order by t.session_id, t.ended_at desc, t.id desc
      ) h
      where h.error_count > 0
        and not exists (select 1 from last_runs_all l where l.session_id = h.session_id)
    )`;
}

import { type SQL, sql } from "drizzle-orm";
import { projectParam } from "@/lib/platform/db/project-param";
import type { TraceSummaryRow } from "../clickhouse/readers";
import { jsonRowsRelation } from "../clickhouse/step-events";

/**
 * A session's failure by its last run (RAT-2130): a session
 * failed when its last run (the latest-starting trace of its turns) failed by the shared
 * failed-run rule (`otel_trace_summaries.run_failed`: root span or last model call failed). One
 * failed step or one failed earlier run the agent recovered from does not fail it. A session with
 * no summarized trace reads its last turn: failed when that turn has an error step.
 */

/** A trace summary row (`alias`) says its run failed; a row from before 0126 reads its root span. */
export function runFailedSql(alias: string): SQL<boolean> {
  const s = sql.raw(alias);
  return sql<boolean>`coalesce(${s}.run_failed, ${s}.root_error, false)`;
}

/**
 * `<name> (session_id, failed)`: per session in `sessionTraces` (a relation with `session_id` and
 * `trace_id`), whether its latest-starting summarized trace failed. A session whose traces have
 * no summary has no row. `project` is the id, or its `projectParam` in a read by keys. `summaries`
 * is `otel_trace_summaries`, the name of a relation of its rows, or `summaryRowsRelation`.
 */
export function lastRunCte(
  name: string,
  project: string | SQL,
  sessionTraces: string,
  summaries: string | SQL = "otel_trace_summaries",
): SQL {
  return sql`${sql.raw(name)} as (
      select distinct on (r.session_id) r.session_id, ${runFailedSql("s")} as failed
      from ${sql.raw(sessionTraces)} r
      join ${relation(summaries)} s on s.project_id = ${project} and s.trace_id = r.trace_id
      order by r.session_id, s.started_at desc, s.trace_id desc
    )`;
}

/**
 * Summary rows read from ClickHouse `traces` (`clickhouse/readers.ts#traceSummaryRows`) as a
 * relation with the columns of `otel_trace_summaries` that the Sessions reads take. A Sessions
 * read joins the turn ledger, which is in Postgres, with the summaries: on ClickHouse it reads the
 * trace ids from the ledger, these rows from ClickHouse, then runs its Postgres query on them.
 */
export function summaryRowsRelation(projectId: string, rows: readonly TraceSummaryRow[]): SQL {
  return jsonRowsRelation(
    rows,
    `x(trace_id text, started_at timestamptz, input_tokens bigint, output_tokens bigint,
      cost_usd numeric, run_failed boolean, root_error boolean)`,
    sql`${projectId}::uuid as project_id, x.*`,
  );
}

function relation(summaries: string | SQL): SQL {
  return typeof summaries === "string" ? sql.raw(summaries) : summaries;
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
 *
 * One row per turn and summarized trace, then one group by per session: no join reads a CTE, so
 * the planner cannot loop over a whole-project list. The project is a parameter
 * (`projectParam`): each trace finds its summary by its key, also in a project that the
 * statistics do not know. `events` stands for `trace_events` (on ClickHouse, the events of the
 * project's steps, `clickhouse/step-events.ts`).
 */
export function failedSessionsByLastRunCte(
  projectId: string,
  otlpKey: string,
  summaries: string | SQL = "otel_trace_summaries",
  events: string | SQL = "trace_events",
): SQL {
  const project = projectParam(projectId);
  return sql`with session_runs as (
      select f.session_id, f.id as turn_id, f.ended_at as turn_ended_at, f.error_count,
        s.trace_id, s.started_at, ${runFailedSql("s")} as failed
      from trace_turns f
      left join ${relation(summaries)} s on s.project_id = f.project_id
        and f.turn_key like ${`${otlpKey}%`} and s.trace_id = substr(f.turn_key, ${otlpKey.length + 1})
      where f.project_id = ${project}
      union all
      select f.session_id, f.id, f.ended_at, f.error_count, s.trace_id, s.started_at, ${runFailedSql("s")}
      from trace_turns f
      join trace_turn_steps st on st.project_id = f.project_id and st.turn_id = f.id
      join ${relation(events)} e on e.project_id = st.project_id and e.id = st.trace_event_id
      join ${relation(summaries)} s on s.project_id = e.project_id and s.trace_id = e.trace_id
      where f.project_id = ${project}
        -- The steps of an otlp: turn carry the trace of its key (rule 4 of ledger/turns/segment.ts).
        and f.turn_key not like ${`${otlpKey}%`}
    ),
    failed_sessions as (
      select r.session_id from session_runs r
      group by r.session_id
      having coalesce(
        (array_agg(r.failed order by r.started_at desc, r.trace_id desc) filter (where r.trace_id is not null))[1],
        (array_agg(r.error_count > 0 order by r.turn_ended_at desc, r.turn_id desc))[1],
        false
      )
    )`;
}

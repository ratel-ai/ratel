import { sql } from "drizzle-orm";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import type { ProblemWindow } from "@/lib/readings/session-issues/queries";
import type { RunCompletion, RunSummary } from "@/lib/readings/trace-problems/types";

/**
 * The window's runs for the "Ended without an answer" rule
 * (`readings/trace-problems/detect-run.ts`): each OTel trace with when it
 * started and how long it took (`otel_trace_summaries`), and what task
 * completion says of the task it belongs to (`trace_task_outcomes`, written
 * with `sentimentAnalysis` on).
 *
 * A run is the turn `otlp:<trace id>`; a task lists its turns. Where no task
 * holds the run, its completion is null: task completion is off, or has not
 * read it yet. Whether a run ended without an answer is not read here: the
 * rule reads it from the run's model calls, as Agent health reads "Aborted".
 */

/** The most runs one read takes. */
export const RUN_SUMMARY_LIMIT = 200_000;

const COMPLETED: ReadonlySet<string> = new Set(["completed", "completed_after_friction"]);

/** A task's stored result as the rule reads it; null when no task holds the run. */
export function runCompletionOf(result: string | null): RunCompletion | null {
  if (result === null) return null;
  if (COMPLETED.has(result)) return "completed";
  return result === "not_completed" ? "not_completed" : "unknown";
}

interface StoredRun extends Record<string, unknown> {
  trace_id: string;
  at_ms: string | number;
  duration_ms: number;
  result: string | null;
}

/** Newest first and capped. The tasks are unnested once for the window, so no run looks its task up alone. */
export async function readRunSummaries(
  db: BoundReadDb,
  projectId: string,
  window: ProblemWindow,
  limit: number = RUN_SUMMARY_LIMIT,
): Promise<RunSummary[]> {
  const from = window.from.toISOString();
  const to = window.to.toISOString();
  const result = await db.execute<StoredRun>(sql`
    with task_runs as (
      select t.turn_key, min(o.result) filter (where o.result = 'not_completed') as failed,
             min(o.result) filter (where o.result in ('completed', 'completed_after_friction')) as done,
             min(o.result) as any_result
        from trace_task_outcomes o
        cross join lateral unnest(o.turn_ids) as u(turn_id)
        join trace_turns t on t.project_id = o.project_id and t.id = u.turn_id
       where o.project_id = ${projectId}
         and o.ended_at >= ${from}::timestamptz
         and o.started_at <= ${to}::timestamptz
         and t.turn_key like 'otlp:%'
       group by t.turn_key
    )
    select s.trace_id, (extract(epoch from s.started_at) * 1000)::bigint as at_ms, s.duration_ms,
           -- A run in two tasks (a rebuild in flight): not completed wins, then completed.
           coalesce(r.failed, r.done, r.any_result) as result
      from otel_trace_summaries s
      left join task_runs r on r.turn_key = 'otlp:' || s.trace_id
     where s.project_id = ${projectId}
       and s.started_at >= ${from}::timestamptz
       and s.started_at <= ${to}::timestamptz
     order by s.started_at desc
     limit ${limit}`);
  return result.rows.map((row) => ({
    traceId: row.trace_id,
    at: Number(row.at_ms),
    durationMs: Number(row.duration_ms),
    completion: runCompletionOf(row.result),
  }));
}

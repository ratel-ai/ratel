import { sql } from "drizzle-orm";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import type { ProblemWindow } from "@/lib/readings/session-issues/queries";
import type { RunSummary } from "@/lib/readings/trace-problems/types";

/**
 * The window's runs for the "Ended without an answer" rule
 * (`readings/trace-problems/detect-run.ts`): each OTel trace with when it
 * started, how long it took and whether it ended on an error
 * (`otel_trace_summaries`). Whether a run ended without an answer is not read
 * here: the rule reads it from the run's model calls. Each run also carries the
 * task it is one of (`trace_turns.workflow_id` of the run's own turn), for the
 * rule that compares a task's runs on two models
 * (`readings/trace-problems/model-route.ts`).
 */

/** The turn key of a run's own turn: this prefix, then the trace id. */
const OTLP_KEY = "otlp:";

/** The most runs one read takes. */
export const RUN_SUMMARY_LIMIT = 200_000;

interface StoredRun extends Record<string, unknown> {
  trace_id: string;
  at_ms: string | number;
  duration_ms: number;
  has_error: boolean;
  release: string | null;
  task: string | null;
}

/** Newest first and capped. */
export async function readRunSummaries(
  db: BoundReadDb,
  projectId: string,
  window: ProblemWindow,
  limit: number = RUN_SUMMARY_LIMIT,
): Promise<RunSummary[]> {
  const from = window.from.toISOString();
  const to = window.to.toISOString();
  const result = await db.execute<StoredRun>(sql`
    select s.trace_id, (extract(epoch from s.started_at) * 1000)::bigint as at_ms, s.duration_ms, s.has_error,
           -- The release is the root span's: one lookup a run on (project_id, trace_id, root first).
           (select r.attributes ->> 'service.version' from otel_spans r
             where r.project_id = s.project_id and r.trace_id = s.trace_id
             order by (r.parent_span_id is null) desc, r.started_at
             limit 1) as release,
           -- The task is the run's own turn's: one lookup a run on (project_id, turn_key).
           (select tt.workflow_id from trace_turns tt
             where tt.project_id = s.project_id and tt.turn_key = ${OTLP_KEY}::text || s.trace_id
               and tt.workflow_id is not null
             limit 1) as task
      from otel_trace_summaries s
     where s.project_id = ${projectId}
       and s.started_at >= ${from}::timestamptz
       and s.started_at <= ${to}::timestamptz
     order by s.started_at desc
     limit ${limit}`);
  return result.rows.map((row) => ({
    traceId: row.trace_id,
    at: Number(row.at_ms),
    durationMs: Number(row.duration_ms),
    failed: row.has_error === true,
    release: row.release,
    task: row.task,
  }));
}

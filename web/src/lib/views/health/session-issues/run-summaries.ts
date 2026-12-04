import { sql } from "drizzle-orm";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import type { ProblemWindow } from "@/lib/readings/session-issues/queries";
import type { RunSummary } from "@/lib/readings/trace-problems/types";

/**
 * The window's runs for the "Ended without an answer" rule
 * (`readings/trace-problems/detect-run.ts`): each OTel trace with when it
 * started, how long it took and whether it ended on an error
 * (`otel_trace_summaries`). Whether a run ended without an answer is not read
 * here: the rule reads it from the run's model calls.
 */

/** The most runs one read takes. */
export const RUN_SUMMARY_LIMIT = 200_000;

interface StoredRun extends Record<string, unknown> {
  trace_id: string;
  at_ms: string | number;
  duration_ms: number;
  has_error: boolean;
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
    select s.trace_id, (extract(epoch from s.started_at) * 1000)::bigint as at_ms, s.duration_ms, s.has_error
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
  }));
}

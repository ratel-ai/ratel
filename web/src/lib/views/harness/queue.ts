import { and, eq, inArray, sql } from "drizzle-orm";
import { enqueueJob } from "@/lib/jobs/queries";
import { jobs } from "@/lib/jobs/schema";
import { getDb } from "@/lib/platform/db/client";
import type { HarnessDb } from "./queries";

/** The job that takes a harness run as far as it can go now. */
export const ADVANCE_HARNESS_RUN_JOB = "advance_harness_run" as const;

export type AdvancePayload = { runId: string };

/** Queues the job of a run, unless one waits or runs. */
export async function queueHarnessRun(
  projectId: string,
  runId: string,
  db: HarnessDb = getDb(),
): Promise<{ queued: boolean }> {
  const [open] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.projectId, projectId),
        eq(jobs.kind, ADVANCE_HARNESS_RUN_JOB),
        inArray(jobs.status, ["queued", "running"]),
        sql`${jobs.payload}->>'runId' = ${runId}`,
      ),
    )
    .limit(1);
  if (open) return { queued: false };
  const payload: AdvancePayload = { runId };
  await enqueueJob({ projectId, kind: ADVANCE_HARNESS_RUN_JOB, payload }, db);
  return { queued: true };
}

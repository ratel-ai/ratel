import { and, eq, sql } from "drizzle-orm";
import { REPOSITORY_DETECT_JOB } from "@/lib/jobs/kinds";
import { enqueueJob } from "@/lib/jobs/queries";
import { jobs } from "@/lib/jobs/schema";
import { getDb } from "@/lib/platform/db/client";
import type { DetectJobPayload } from "./job";

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update">;

/**
 * Queues the detection of a repository's code agents, once: a detection of the same repository
 * that still waits takes the new commit instead of a second job. Each detection is model calls
 * the customer pays for, and a burst of pushes must not pay for each. The project's running cap
 * runs its jobs one at a time, so the latest commit is the last one written.
 */
export async function queueDetection(
  input: { projectId: string; repositoryId: number; sha?: string },
  db: Db = getDb(),
): Promise<{ id: string }> {
  const payload: DetectJobPayload = {
    repositoryId: input.repositoryId,
    ...(input.sha ? { sha: input.sha } : {}),
  };
  const [updated] = await db
    .update(jobs)
    .set({ payload })
    .where(
      and(
        eq(jobs.projectId, input.projectId),
        eq(jobs.kind, REPOSITORY_DETECT_JOB),
        eq(jobs.status, "queued"),
        sql`(${jobs.payload}->>'repositoryId')::bigint = ${input.repositoryId}`,
      ),
    )
    .returning({ id: jobs.id });
  if (updated) return updated;
  return enqueueJob({ projectId: input.projectId, kind: REPOSITORY_DETECT_JOB, payload }, db);
}

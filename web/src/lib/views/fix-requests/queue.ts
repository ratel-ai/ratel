import { and, eq } from "drizzle-orm";
import { enqueueJob, type JobsDb } from "@/lib/jobs/queries";
import { jobs } from "@/lib/jobs/schema";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { fixRequestsEnabled } from "./gate";

/**
 * Queues `reconcile_fix_requests` for a project (RTL-2302) after something that can move a fix:
 * a draft, an eval run, a shipment, an archive or a restore. The handler (`agents/fix-requests`)
 * reads every fix of the project, so one queued job covers any number of changes. With the
 * `fixRequests` switch off it queues nothing. A failure is logged and never fails the caller.
 */

export const RECONCILE_FIX_REQUESTS_JOB = "reconcile_fix_requests" as const;

const logger = getLogger("fix-requests/queue");

export type QueueDeps = {
  db: JobsDb;
  enabled: (projectId: string) => Promise<boolean>;
};

export async function queueFixRequestsReconcile(
  projectId: string,
  deps: Partial<QueueDeps> = {},
): Promise<void> {
  try {
    const enabled = deps.enabled ?? ((id: string) => fixRequestsEnabled({ projectId: id }));
    if (!(await enabled(projectId))) return;
    const db = deps.db ?? getDb();
    const [waiting] = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.projectId, projectId),
          eq(jobs.kind, RECONCILE_FIX_REQUESTS_JOB),
          eq(jobs.status, "queued"),
        ),
      )
      .limit(1);
    if (waiting) return;
    await enqueueJob({ projectId, kind: RECONCILE_FIX_REQUESTS_JOB }, db);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "fix_requests_reconcile_queue_failed");
  }
}

import { and, eq } from "drizzle-orm";
import { enqueueJob, type JobsDb } from "@/lib/jobs/queries";
import { jobs } from "@/lib/jobs/schema";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { fixRequestsEnabled } from "@/lib/views/fix-requests/gate";

/**
 * Queues `propose_prompt_edits` for a project (RTL-2303): after a signal run, or when a person or
 * an agent asks (`propose_prompt_edits`, the fix's Redraft). One queued job covers every prompt of
 * the project. With `fixRequests` off it queues nothing. A failure is logged and never fails the
 * caller.
 */

export const PROPOSE_PROMPT_EDITS_JOB = "propose_prompt_edits" as const;

export type ProposePayload = {
  /** Draft again the proposals that failed or were refused by the budget. */
  redraft?: boolean;
  /** Only this Catalog prompt. */
  promptId?: string;
  /** Who asked; absent for the job's own run. */
  requestedBy?: string;
};

const logger = getLogger("prompt-edits/queue");

export async function queuePromptEdits(
  projectId: string,
  payload: ProposePayload = {},
  deps: { db?: JobsDb; enabled?: (projectId: string) => Promise<boolean> } = {},
): Promise<{ queued: boolean }> {
  try {
    const enabled = deps.enabled ?? ((id: string) => fixRequestsEnabled({ projectId: id }));
    if (!(await enabled(projectId))) return { queued: false };
    const db = deps.db ?? getDb();
    const [waiting] = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.projectId, projectId),
          eq(jobs.kind, PROPOSE_PROMPT_EDITS_JOB),
          eq(jobs.status, "queued"),
        ),
      )
      .limit(1);
    if (waiting) return { queued: true };
    await enqueueJob({ projectId, kind: PROPOSE_PROMPT_EDITS_JOB, payload }, db);
    return { queued: true };
  } catch (err) {
    logger.error({ err, project_id: projectId }, "prompt_edits_queue_failed");
    return { queued: false };
  }
}

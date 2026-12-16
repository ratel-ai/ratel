import { and, eq } from "drizzle-orm";
import { enqueueJob, type JobsDb } from "@/lib/jobs/queries";
import { jobs } from "@/lib/jobs/schema";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";

/**
 * Queues `propose_prompt_edits` for a project (RTL-2303): after a signal run, or when a person or
 * an agent asks (`propose_prompt_edits`, the fix's Redraft). One queued job covers every prompt of
 * the project. A failure is logged and never fails the caller.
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
  deps: { db?: JobsDb } = {},
): Promise<{ queued: boolean }> {
  try {
    const db = deps.db ?? getDb();
    const waiting = await db
      .select({ payload: jobs.payload })
      .from(jobs)
      .where(
        and(
          eq(jobs.projectId, projectId),
          eq(jobs.kind, PROPOSE_PROMPT_EDITS_JOB),
          eq(jobs.status, "queued"),
        ),
      );
    // A waiting job with the same ask covers this one; a redraft or one prompt is its own ask.
    if (waiting.some((job) => sameAsk(job.payload, payload))) return { queued: true };
    await enqueueJob({ projectId, kind: PROPOSE_PROMPT_EDITS_JOB, payload }, db);
    return { queued: true };
  } catch (err) {
    logger.error({ err, project_id: projectId }, "prompt_edits_queue_failed");
    return { queued: false };
  }
}

/** The same ask: the same redraft and prompt, whoever asked. */
function sameAsk(waiting: unknown, payload: ProposePayload): boolean {
  const other = (waiting ?? {}) as ProposePayload;
  return (
    (other.redraft ?? false) === (payload.redraft ?? false) && other.promptId === payload.promptId
  );
}

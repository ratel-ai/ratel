import type { Registration } from "@/lib/contracts/registry";
import { JOB_ASKS, jobAskFor } from "@/lib/jobs/job-ask";
import { inProjectLogContext } from "@/lib/jobs/project-context";
import { computeSeams } from "@/lib/readings/trace-signals/signals/compute-job";
import { evalGateSeams } from "@/lib/views/eval-gate/seams";
import { draftFixJob, enqueueProjectFixDrafts } from "@/lib/views/fix-drafts/job";
import { type DraftFixJobPayload, resolveFixChange } from "@/lib/views/fix-drafts/resolve";
import { fixDraftSpendSince } from "@/lib/views/fix-drafts/store";
import { queueFixRequestsReconcile } from "@/lib/views/fix-requests/queue";
import { queuePromptEdits } from "@/lib/views/prompt-edits/queue";

/**
 * Fix drafts' registration (upstream's `draft_fix` line in `lib/jobs/handlers.ts`), and what it
 * supplies to the eval gate: the drafted change of a fix, and what drafts spent, so they share the
 * one daily budget. Filled when this module loads; the eval gate's `service` and `page-model`
 * import it for that, so the web process has it as well as the worker.
 */
export const evalGateSeamFills = {
  resolveChange: resolveFixChange,
  spendSince: fixDraftSpendSince,
};

export function fillEvalGateSeams(seams: typeof evalGateSeams = evalGateSeams): void {
  seams.resolveChange = evalGateSeamFills.resolveChange;
  if (!seams.spendSince.includes(evalGateSeamFills.spendSince))
    seams.spendSince.push(evalGateSeamFills.spendSince);
}

fillEvalGateSeams();

/** A completed signal run queues drafts for the project's new rewrite and tell-apart fixes. */
export const computeSeamFills: Required<Pick<typeof computeSeams, "enqueueFixDrafts">> = {
  enqueueFixDrafts: async (projectId) => {
    await enqueueProjectFixDrafts(projectId);
    // RTL-2303: the same run's failed runs can carry a prompt edit (`fixRequests`).
    await queuePromptEdits(projectId);
  },
};

export function fillComputeSeams(seams: typeof computeSeams = computeSeams): void {
  Object.assign(seams, computeSeamFills);
}

fillComputeSeams();

export const fixDraftsRegistration: Registration = {
  // In the project's log context, so `model_call` lines carry the project and organization.
  jobs: {
    draft_fix: inProjectLogContext(
      jobAskFor<DraftFixJobPayload>(JOB_ASKS.draft_fix),
      async (job) => {
        const result = await draftFixJob(job.projectId, job.payload);
        // RTL-2302: a draft, or a refused budget, can change what the fix needs (`fixRequests`).
        await queueFixRequestsReconcile(job.projectId);
        return result;
      },
    ),
  },
};

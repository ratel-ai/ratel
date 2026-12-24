import type { Registration } from "@/lib/contracts/registry";
import { JOB_ASKS, jobAskFor } from "@/lib/jobs/job-ask";
import { inProjectLogContext } from "@/lib/jobs/project-context";
import { providersForProject } from "@/lib/platform/provider-routing";
import { evalGateSeams } from "@/lib/views/eval-gate/seams";
import { fixRequestsEnabled } from "@/lib/views/fix-requests/gate";
import { queueFixRequestsReconcile } from "@/lib/views/fix-requests/queue";
import { proposePromptEdits } from "./draft";
import { PROPOSE_PROMPT_EDITS_JOB, type ProposePayload } from "./queue";
import { promptEditSpendSince } from "./store";
import { liveProposeDeps } from "./wiring";

/**
 * The prompt edits' registration (RTL-2303): the job `propose_prompt_edits`, queued after a signal
 * run (`fix-drafts/register.ts`) or on request (`propose_prompt_edits`). The switch `fixRequests`
 * is read again when the job runs. Its drafts share the organization's one daily model budget with
 * the fix drafts and the evals (`evalGateSeams.spendSince`).
 */

export function fillPromptEditSpend(seams: typeof evalGateSeams = evalGateSeams): void {
  if (!seams.spendSince.includes(promptEditSpendSince)) seams.spendSince.push(promptEditSpendSince);
}

fillPromptEditSpend();

export const promptEditsRegistration: Registration = {
  jobs: {
    [PROPOSE_PROMPT_EDITS_JOB]: inProjectLogContext(
      jobAskFor<ProposePayload>(JOB_ASKS.propose_prompt_edits),
      async (job) => {
        if (!(await fixRequestsEnabled({ projectId: job.projectId }))) return { status: "off" };
        const payload = (job.payload ?? {}) as ProposePayload;
        const report = await proposePromptEdits(
          job.projectId,
          liveProposeDeps(payload, await providersForProject(job.projectId)),
        );
        // A new proposal is a new fix: it can need a person (`fixRequests`).
        await queueFixRequestsReconcile(job.projectId);
        return report;
      },
    ),
  },
};

import type { Registration } from "@/lib/contracts/registry";
import { jobAskFor } from "@/lib/jobs/job-ask";
import { inProjectLogContext } from "@/lib/jobs/project-context";
import { computeSeams } from "@/lib/readings/trace-signals/signals/compute-job";
import { evalGateSeams } from "@/lib/views/eval-gate/seams";
import { enqueueIssueJudge, judgeSessionIssuesJob } from "./job";
import { judgeSpendSince } from "./store";

/**
 * The issue judge's registration: its job, the signal run's seam that queues it once the session
 * issues are stored, and its spend reader on the organization's one daily budget. Filled when this
 * module loads.
 */
export const computeSeamFills: Required<Pick<typeof computeSeams, "enqueueIssueJudge">> = {
  enqueueIssueJudge: (projectId, organization) => enqueueIssueJudge(projectId, organization),
};

export function fillComputeSeams(seams: typeof computeSeams = computeSeams): void {
  Object.assign(seams, computeSeamFills);
}

export function fillEvalGateSeams(seams: typeof evalGateSeams = evalGateSeams): void {
  if (!seams.spendSince.includes(judgeSpendSince)) seams.spendSince.push(judgeSpendSince);
}

fillComputeSeams();
fillEvalGateSeams();

export const issueJudgeRegistration: Registration = {
  // In the project's log context, so `model_call` lines carry the project and organization.
  jobs: {
    judge_session_issues: inProjectLogContext(
      jobAskFor<{ checksOnly?: boolean }>({
        words: "Judge session issues",
        allow: { checksOnly: false },
      }),
      // `checksOnly`: only the causes that wait for their check (a finding the agent recorded).
      (job) =>
        judgeSessionIssuesJob(
          job.projectId,
          (job.payload as { checksOnly?: unknown } | null)?.checksOnly === true
            ? { checksOnly: true }
            : {},
        ),
    ),
  },
};

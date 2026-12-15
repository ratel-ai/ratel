import type { Registration } from "@/lib/contracts/registry";
import { computeSeams } from "@/lib/readings/trace-signals/signals/compute-job";
import { storeSessionIssues } from "./store";

/**
 * Session issues' registration: no job of its own. Loading this module fills the signal run's
 * seam, so a completed run stores the window's session issues (`store.ts`) for Fixes. Upstream calls the store from `compute-job.ts` itself; here
 * the readings layer cannot import this one, so the step arrives through `computeSeams`.
 */
export const computeSeamFills: Required<Pick<typeof computeSeams, "storeSessionIssues">> = {
  storeSessionIssues: (_organization, input) => storeSessionIssues(input),
};

export function fillComputeSeams(seams: typeof computeSeams = computeSeams): void {
  Object.assign(seams, computeSeamFills);
}

fillComputeSeams();

export const sessionIssuesRegistration: Registration = {};

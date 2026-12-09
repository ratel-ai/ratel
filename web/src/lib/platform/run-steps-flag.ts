import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * `runSteps` (ADR-0020): Ratel reads every project by the steps its traces show, not as a chat. A
 * step is any span: a model call, a tool call, a search, an agent step, a pipeline stage. One
 * switch for all of it: Tasks › By steps (every turn grouped by its steps, with each step's fail
 * rate, retries, time and the hops between them); content asked for only on the step types the
 * traces hold (a tool server is never told "content isn't captured"); readings that need words say
 * "Not measured" without them; a trace without a model call opens as a run timeline; and the
 * run-level issues (failures by release, stalled calls, gave up after a failure). Off, everything
 * reads as before #571.
 *
 * A core switch (ADR-0004), off by default. Ratel Cloud decides it as `cloud-run-steps` in
 * Admin › Flags, per organization.
 */
export const RUN_STEPS_FLAG = "runSteps" as const;

/** Whether run steps are on for this subject. Never throws: a failed decision is off. */
export function runStepsOn(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(RUN_STEPS_FLAG, subject, deps);
}

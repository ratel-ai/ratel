import { setStepSkipped } from "./queries";
import { isOnboardingStep, type OnboardingStepId, skippable } from "./steps";

export type SkipDeps = {
  setSkipped(projectId: string, step: OnboardingStepId, skipped: boolean): Promise<void>;
};

export const defaultSkipDeps: SkipDeps = {
  setSkipped: (projectId, step, skipped) => setStepSkipped(projectId, step, skipped),
};

/**
 * Marks a step skipped, or brings it back: the console's `skipOnboardingStepAction` and the MCP
 * `onboarding_skip_step` both call this, after their own access and switch checks.
 */
export async function skipOnboardingStep(
  projectId: string,
  step: unknown,
  skipped: boolean,
  deps: SkipDeps = defaultSkipDeps,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isOnboardingStep(step)) return { ok: false, error: "No such onboarding step." };
  if (!skippable(step)) {
    return { ok: false, error: "The name step cannot be skipped: it is the project." };
  }
  await deps.setSkipped(projectId, step, skipped);
  return { ok: true };
}

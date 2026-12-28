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
 * `onboarding_skip_step` both call this, after their own access checks. It takes one step or a
 * list (the Overview checklist's Dismiss skips every step left in one request). A list with a
 * step that cannot be skipped writes none of them.
 */
export async function skipOnboardingStep(
  projectId: string,
  step: unknown,
  skipped: boolean,
  deps: SkipDeps = defaultSkipDeps,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const steps: unknown[] = Array.isArray(step) ? step : [step];
  if (steps.length === 0 || !steps.every(isOnboardingStep)) {
    return { ok: false, error: "No such onboarding step." };
  }
  if (!steps.every(skippable)) {
    return { ok: false, error: "The name step cannot be skipped: it is the project." };
  }
  for (const id of steps) await deps.setSkipped(projectId, id, skipped);
  return { ok: true };
}

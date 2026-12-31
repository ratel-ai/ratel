import { composition } from "@/lib/composition/ports";
import { SETUP_COMPLETE } from "@/lib/console/onboarding/plan/marks";
import { countedSteps, skippableSteps } from "@/lib/console/onboarding/plan/setup";
import type { OnboardingPlanPort } from "@/lib/contracts/onboarding-plan";
import { setStepsSkipped } from "./queries";

export type SkipDeps = {
  setSkipped(projectId: string, steps: readonly string[], skipped: boolean): Promise<void>;
  /** The edition's plan: its own steps are skipped the same way. */
  port?: OnboardingPlanPort;
};

export const defaultSkipDeps = (): SkipDeps => ({
  setSkipped: (projectId, steps, skipped) => setStepsSkipped(projectId, steps, skipped),
  ...(composition.onboardingPlan ? { port: composition.onboardingPlan } : {}),
});

/**
 * Marks steps skipped, or brings them back: "Not now" on a setup card (each step that the card
 * settles) and the MCP `onboarding_skip_step` both call this, after their own access checks.
 */
export async function skipOnboardingSteps(
  projectId: string,
  steps: readonly unknown[],
  skipped: boolean,
  deps: SkipDeps = defaultSkipDeps(),
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (steps.includes("name")) {
    return { ok: false, error: "The name step cannot be skipped: it is the project." };
  }
  const known = new Set<unknown>(skippableSteps(deps.port));
  const named = steps.filter((step): step is string => known.has(step));
  if (named.length === 0 || named.length !== steps.length) {
    return { ok: false, error: "No such onboarding step." };
  }
  // A step of a counted card that comes back opens a setup that was complete again.
  const reopens = !skipped && countedSteps(deps.port).some((step) => named.includes(step));
  await deps.setSkipped(projectId, reopens ? [...named, SETUP_COMPLETE] : named, skipped);
  return { ok: true };
}

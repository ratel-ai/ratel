import { onboardingFlowEnabled } from "./gate";
import { readOnboardingFlow } from "./readers";
import type { OnboardingFlow } from "./steps";

export type MemberFlowDeps = {
  enabled: typeof onboardingFlowEnabled;
  readFlow(project: { id: string; organizationId: string }): Promise<OnboardingFlow>;
};

const defaultDeps: MemberFlowDeps = {
  enabled: (subject) => onboardingFlowEnabled(subject),
  readFlow: (project) => readOnboardingFlow(project),
};

/**
 * The flow a signed-in member sees: null with `onboardingFlow` off for them, and then nothing is
 * read. `/onboarding/<projectId>` and the Overview checklist both start here.
 */
export async function flowForMember(
  project: { id: string; organizationId: string },
  actor: string | undefined,
  deps: MemberFlowDeps = defaultDeps,
): Promise<OnboardingFlow | null> {
  const on = await deps.enabled({
    organizationId: project.organizationId,
    projectId: project.id,
    ...(actor ? { actor } : {}),
  });
  return on ? deps.readFlow(project) : null;
}

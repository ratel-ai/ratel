import {
  type FeatureFlagDeps,
  featureEnabled,
  featureOffForAll,
} from "@/lib/platform/experimental-features";

/**
 * Whether the onboarding flow is on: the `onboardingFlow` switch, off by default (ADR-0004). It
 * gates the onboarding MCP operations and where an empty organization lands.
 * Owner: marcelloghiozzi. Remove this file and the flag once it is on for every organization.
 */
export function onboardingFlowEnabled(
  subject: { organizationId?: string; projectId?: string; actor?: string },
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled("onboardingFlow", subject, deps);
}

/** Whether the switch is off for everyone, known with no subject. */
export function onboardingFlowOffForAll(deps: Partial<FeatureFlagDeps> = {}): boolean {
  return featureOffForAll("onboardingFlow", deps);
}

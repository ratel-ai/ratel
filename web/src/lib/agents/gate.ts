import type { FlagSubject } from "@/lib/contracts/feature-flags";
import {
  type FeatureFlagDeps,
  featureEnabled,
  organizationIdsWithFeature,
} from "@/lib/platform/experimental-features";

/**
 * Whether the agents are on: the `agents` switch, off by default (ADR-0014). It gates the Agent
 * tab, the agent operations and the runs.
 * Owner: rstagi. Remove this file and the flag once it is on for every organization.
 */
export function agentsEnabled(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled("agents", subject, deps);
}

/** The organizations whose console shows the Agent tab. A failed decision hides it. */
export function agentsOrganizationIds(
  organizations: ReadonlyArray<{ id: string }>,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<string[]> {
  return organizationIdsWithFeature("agents", organizations, deps);
}

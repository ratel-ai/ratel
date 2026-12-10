import type { FlagSubject } from "@/lib/contracts/feature-flags";
import {
  type FeatureFlagDeps,
  featureEnabled,
  organizationIdsWithFeature,
} from "@/lib/platform/experimental-features";

/**
 * Whether the Overview's agent works as a setup instead of a chat: a note at the top and the cards,
 * the HUD's asks change them, Reply makes a card's next version. The `overviewSetup` switch, on
 * top of `agents`. Owner: marcelloghiozzi. Remove this file and the flag once it is on for every
 * organization.
 */
export async function overviewSetupEnabled(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  if (!(await featureEnabled("agents", subject, deps))) return false;
  return featureEnabled("overviewSetup", subject, deps);
}

/**
 * The organizations whose console has the setup, for the floating agent on every page: there a
 * Reply on a card asks for its next version too. A failed decision leaves it off.
 */
export async function overviewSetupOrganizationIds(
  organizations: ReadonlyArray<{ id: string }>,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<string[]> {
  const [agents, setup] = await Promise.all([
    organizationIdsWithFeature("agents", organizations, deps),
    organizationIdsWithFeature("overviewSetup", organizations, deps),
  ]);
  return setup.filter((id) => agents.includes(id));
}

import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * Whether the Overview's agent works as a setup instead of a chat: a note at the top and the cards,
 * the HUD's asks change them, Edit makes a card's next version. The `overviewSetup` switch, on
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

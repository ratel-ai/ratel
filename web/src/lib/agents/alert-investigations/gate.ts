import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * Whether the project agent investigates each alert that fires (RTL-2428): the
 * `alertInvestigation` switch, off by default. Owner: rstagi. Remove this file and the flag once
 * it is on for every organization.
 */
export const ALERT_INVESTIGATION_FLAG = "alertInvestigation" as const;

export function alertInvestigationEnabled(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(ALERT_INVESTIGATION_FLAG, subject, deps);
}

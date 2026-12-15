import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * Whether a fix that needs a person opens a request and a card (RTL-2302): the `fixRequests`
 * switch, off by default. Owner: rstagi. Remove this file and the flag once it is on for every
 * organization.
 */
export const FIX_REQUESTS_FLAG = "fixRequests" as const;

export function fixRequestsEnabled(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(FIX_REQUESTS_FLAG, subject, deps);
}

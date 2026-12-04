import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";
import type { Organization } from "@/lib/platform/organizations";
import { sessionIssuesEnabled } from "@/lib/views/health/session-issues/gate";

/**
 * Whether proven fixes (`provenFixes`) is on: Fixes lists only changes that can be stated
 * without the customer's code, and the task pages show no draft when Fixes cannot be read.
 * Decided for the PROJECT's organization, never a person's active one, off by default, and off
 * when it cannot be read.
 *
 * Owned (ADR-0004): the switch is the core's `provenFixes` (`FF_PROVEN_FIXES`); upstream reads
 * its own `cloud-proven-fixes`. The last argument is the flag read's deps.
 */
export const PROVEN_FIXES_FLAG = "provenFixes" as const;

export async function provenFixesEnabled(
  organization: Pick<Organization, "id">,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  try {
    return await featureEnabled(PROVEN_FIXES_FLAG, { organizationId: organization.id }, deps);
  } catch {
    return false;
  }
}

/**
 * Whether session issues are stored and read as fixes: `provenFixes` together with
 * `healthSessionIssues`. A fix links to its issue on the Session issues page, so the store and
 * Fixes never run ahead of that page. Upstream decides this on its Session issues flag alone;
 * here everything the fixes add stays behind `provenFixes` as well.
 */
export async function sessionFixesEnabled(
  organization: Pick<Organization, "id">,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  if (!(await provenFixesEnabled(organization, deps))) return false;
  try {
    return await sessionIssuesEnabled(organization, deps);
  } catch {
    return false;
  }
}

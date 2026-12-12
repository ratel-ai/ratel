import type { FlagSubject } from "@/lib/contracts/feature-flags";
import {
  type FeatureFlagDeps,
  featureEnabled,
  organizationIdsWithFeature,
} from "@/lib/platform/experimental-features";

/**
 * Whether the console shows Gian's revamp (2026-12): the sidebar of grouped entries with their new
 * names and the page layout changes. The colors are not behind it. The `consoleRevamp` switch.
 * Owner: rstagi. Remove this file and the flag once it is on for every organization.
 */
export async function consoleRevampEnabled(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled("consoleRevamp", subject, deps);
}

/** The organizations whose console has the revamp, for the rail. A failed decision leaves it off. */
export async function consoleRevampOrganizationIds(
  organizations: ReadonlyArray<{ id: string }>,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<string[]> {
  return organizationIdsWithFeature("consoleRevamp", organizations, deps);
}

/** The revamp for one organization's page (its crumbs and titles). A failed decision leaves it off. */
export async function revampForOrganization(
  organizationId: string,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return consoleRevampEnabled({ organizationId }, deps).catch(() => false);
}

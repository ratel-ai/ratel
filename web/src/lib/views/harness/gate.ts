import {
  type FeatureFlagDeps,
  featureEnabled,
  featureOffForAll,
  organizationIdsWithFeature,
} from "@/lib/platform/experimental-features";

/**
 * Whether the Harness optimizer is on for a project: the `harness` switch, off by default
 * (ADR-0039). Owner: bercaakbayir. Remove this file and the flag once it is on for every
 * organization.
 */
export function harnessEnabledForProject(
  projectId: string,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled("harness", { projectId }, deps);
}

/** Whether the switch is off for every project: a route or a drain step can stop first. */
export function harnessOffForAll(deps: Partial<FeatureFlagDeps> = {}): boolean {
  return featureOffForAll("harness", deps);
}

/** The organizations whose rail shows Harness. A failed decision hides it. */
export function harnessOrganizationIds(
  organizations: ReadonlyArray<{ id: string }>,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<string[]> {
  return organizationIdsWithFeature("harness", organizations, deps);
}

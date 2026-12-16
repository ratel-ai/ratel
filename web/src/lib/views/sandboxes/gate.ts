import {
  type FeatureFlagDeps,
  featureEnabled,
  featureOffForAll,
  organizationIdsWithFeature,
} from "@/lib/platform/experimental-features";

/**
 * Whether Sandboxes are on for a project: the `evals` switch, off by default (ADR-0004). One
 * switch gates the sandbox and the evals together. Owner: rstagi. Remove this file and the flag
 * once it is on for every organization.
 */
export function sandboxesEnabledForProject(
  projectId: string,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled("evals", { projectId }, deps);
}

/**
 * Whether a sandbox version names its source (the branch and the pull request of its push or build)
 * for a project: the `sandboxVersionSource` switch, off by default. Off, nothing new is stored and
 * the versions show the short commit and id. Owner: rstagi. Remove once it has been on in
 * production with no issues, with the off path and its tests.
 */
export function versionSourceEnabled(
  projectId: string,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled("sandboxVersionSource", { projectId }, deps);
}

/** Whether the switch is off for every project, known with no project: a route can answer 404 first. */
export function sandboxesOffForAll(deps: Partial<FeatureFlagDeps> = {}): boolean {
  return featureOffForAll("evals", deps);
}

/** The organizations whose rail shows Sandboxes. A failed decision hides it. */
export function sandboxOrganizationIds(
  organizations: ReadonlyArray<{ id: string }>,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<string[]> {
  return organizationIdsWithFeature("evals", organizations, deps);
}

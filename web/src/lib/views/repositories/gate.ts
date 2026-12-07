import {
  type FeatureFlagDeps,
  featureEnabled,
  featureOffForAll,
  organizationIdsWithFeature,
} from "@/lib/platform/experimental-features";

/**
 * Whether linked repositories are on for a project: the `githubRepositories` switch, decided per
 * organization. Owner: rstagi. Remove this file and the flag once it is on for every organization.
 */
export function repositoriesEnabledForProject(
  projectId: string,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled("githubRepositories", { projectId }, deps);
}

/** Whether the switch is off for every project, known with no project: a route can answer 404 first. */
export function repositoriesOffForAll(deps: Partial<FeatureFlagDeps> = {}): boolean {
  return featureOffForAll("githubRepositories", deps);
}

/** The organizations with the switch on. A failed decision counts as off. */
export function repositoryOrganizationIds(
  organizations: ReadonlyArray<{ id: string }>,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<string[]> {
  return organizationIdsWithFeature("githubRepositories", organizations, deps);
}

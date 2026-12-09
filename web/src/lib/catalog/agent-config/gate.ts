import {
  type FeatureFlagDeps,
  featureEnabled,
  featureOffForAll,
  organizationIdsWithFeature,
} from "@/lib/platform/experimental-features";

/**
 * Whether Prompts and Models are on: the `agentConfig` switch, off by default. It gates the
 * Catalog pages, the session routes, the MCP operations and `GET /v1/agent-config` together.
 * Owner: kayra (RAT-1918). Remove this file and the flag once it is on for every organization.
 */
export function agentConfigEnabledForProject(
  projectId: string,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled("agentConfig", { projectId }, deps);
}

/** Whether the switch is off for every project, known with no project: a route can answer 404 first. */
export function agentConfigOffForAll(deps: Partial<FeatureFlagDeps> = {}): boolean {
  return featureOffForAll("agentConfig", deps);
}

/** The organizations whose rail shows Prompts and Models. A failed decision hides them. */
export function agentConfigOrganizationIds(
  organizations: ReadonlyArray<{ id: string }>,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<string[]> {
  return organizationIdsWithFeature("agentConfig", organizations, deps);
}

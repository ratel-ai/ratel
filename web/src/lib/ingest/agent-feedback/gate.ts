import {
  type FeatureFlagDeps,
  featureEnabled,
  organizationIdsWithFeature,
} from "@/lib/platform/experimental-features";

/**
 * Whether agent feedback is on for a project: the `agentFeedback` switch, off by default. It gates
 * the page, the MCP tool and the arguments that ingest keeps (`capture.ts`).
 * Owner: rstagi. Remove this file and the flag once it is on for every organization.
 */
export const AGENT_FEEDBACK_FLAG = "agentFeedback" as const;

export function agentFeedbackEnabled(
  projectId: string,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(AGENT_FEEDBACK_FLAG, { projectId }, deps);
}

/** The organizations whose rail shows the page. A failed decision hides it. */
export function agentFeedbackOrganizationIds(
  organizations: ReadonlyArray<{ id: string }>,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<string[]> {
  return organizationIdsWithFeature(AGENT_FEEDBACK_FLAG, organizations, deps);
}

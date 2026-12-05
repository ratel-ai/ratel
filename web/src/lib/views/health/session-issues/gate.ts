import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";
import type { Organization } from "@/lib/platform/organizations";

/**
 * Whether Session issues (`healthSessionIssues`) is on: the page under Agent
 * health. Decided for the PROJECT's organization, never a person's active one,
 * so a rollout targets organizations by `organization_id`.
 *
 * Owned (ADR-0004): the switch is the core's `healthSessionIssues`
 * (`FF_HEALTH_SESSION_ISSUES`), off by default; upstream reads its own
 * `cloud-health-session-issues`. The last argument is the flag read's deps.
 */
export const SESSION_ISSUES_FLAG = "healthSessionIssues" as const;

export async function sessionIssuesEnabled(
  organization: Pick<Organization, "id">,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(SESSION_ISSUES_FLAG, { organizationId: organization.id }, deps);
}

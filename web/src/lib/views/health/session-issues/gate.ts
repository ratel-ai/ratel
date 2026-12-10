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

/**
 * Whether Session issues leaves waiting and delegating tools out of the rules that judge a
 * tool's speed (`sessionIssueWaits`, `FF_SESSION_ISSUE_WAITS`), for the PROJECT's organization.
 * Off by default, and off when the switch cannot be read: every tool is then judged, as before.
 */
export const SESSION_ISSUE_WAITS_FLAG = "sessionIssueWaits" as const;

export async function sessionIssueWaitsEnabled(
  organization: Pick<Organization, "id"> | null | undefined,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  if (!organization?.id) return false;
  try {
    return await featureEnabled(
      SESSION_ISSUE_WAITS_FLAG,
      { organizationId: organization.id },
      deps,
    );
  } catch {
    return false;
  }
}

/**
 * Whether Session issues shows more (`sessionIssueCoverage`, `FF_SESSION_ISSUE_COVERAGE`), for the
 * PROJECT's organization: a tool that never works, failures without a reason at the Hypothesis tier,
 * runs cut at a time limit, a second cause of runs without an answer, and repeats of a costly call.
 * Off by default, and off when the switch cannot be read: the page then reads as before.
 */
export const SESSION_ISSUE_COVERAGE_FLAG = "sessionIssueCoverage" as const;

export async function sessionIssueCoverageEnabled(
  organization: Pick<Organization, "id"> | null | undefined,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  if (!organization?.id) return false;
  try {
    return await featureEnabled(
      SESSION_ISSUE_COVERAGE_FLAG,
      { organizationId: organization.id },
      deps,
    );
  } catch {
    return false;
  }
}

export async function sessionIssuesEnabled(
  organization: Pick<Organization, "id">,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(SESSION_ISSUES_FLAG, { organizationId: organization.id }, deps);
}

/**
 * Whether Agent health shows one issue list (`healthOneIssueList`, `FF_HEALTH_ONE_ISSUE_LIST`), for
 * the PROJECT's organization: its own issues and the session issues as rows of one list under the
 * 7 groups. Off by default, and off when the switch cannot be read: each page then reads as before.
 */
export const HEALTH_ONE_ISSUE_LIST_FLAG = "healthOneIssueList" as const;

export async function healthOneIssueListEnabled(
  organization: Pick<Organization, "id"> | null | undefined,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  if (!organization?.id) return false;
  try {
    return await featureEnabled(
      HEALTH_ONE_ISSUE_LIST_FLAG,
      { organizationId: organization.id },
      deps,
    );
  } catch {
    return false;
  }
}

/**
 * Whether an issue or a fix can be archived and put back (`issueArchive`, `FF_ISSUE_ARCHIVE`), for
 * the PROJECT's organization: archiving an issue, putting back an issue or a fix, and the archived
 * lists. "Dismiss" on a fix works with it off. Off by default, and off when the switch cannot be read.
 */
export const ISSUE_ARCHIVE_FLAG = "issueArchive" as const;

export async function issueArchiveEnabled(
  organization: Pick<Organization, "id"> | null | undefined,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  if (!organization?.id) return false;
  try {
    return await featureEnabled(ISSUE_ARCHIVE_FLAG, { organizationId: organization.id }, deps);
  } catch {
    return false;
  }
}

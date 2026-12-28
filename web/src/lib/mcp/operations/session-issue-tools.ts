import type { CoreFlag } from "@/lib/contracts/feature-flags";
import { isProjectBound, type McpAuthContext } from "@/lib/mcp/auth";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";
import { SESSION_ISSUE_AGENT_FLAG } from "@/lib/views/health/issue-judge/gate";
import { ISSUE_ARCHIVE_FLAG, SESSION_ISSUES_FLAG } from "@/lib/views/health/session-issues/gate";

/**
 * The session issue tools a caller is offered, each behind its switch: `get_session_issues`
 * (`sessionIssues`), `set_issue_archived` and `set_fix_archived` (`sessionIssues`), and the
 * Project Agent's `record_issue_finding` and `propose_session_issue` (`sessionIssueModel`). Off,
 * they do not exist.
 */
export type SessionIssueTools = {
  sessionIssues: boolean;
  issueArchive: boolean;
  sessionIssueAgent: boolean;
};

export const NO_SESSION_ISSUE_TOOLS: SessionIssueTools = {
  sessionIssues: false,
  issueArchive: false,
  sessionIssueAgent: false,
};

const SWITCHES = {
  sessionIssues: SESSION_ISSUES_FLAG,
  issueArchive: ISSUE_ARCHIVE_FLAG,
  sessionIssueAgent: SESSION_ISSUE_AGENT_FLAG,
} as const satisfies Record<keyof SessionIssueTools, CoreFlag>;

/**
 * The switches are decided for the organization: a project-bound caller's own, or any of an OAuth
 * caller's (each tool still checks the project's). A failed decision hides the tool.
 */
export async function enabledForCaller(
  flag: CoreFlag,
  auth: McpAuthContext,
  deps: Partial<FeatureFlagDeps>,
): Promise<boolean> {
  try {
    if (isProjectBound(auth)) {
      const organizationId = auth.organization?.id;
      return organizationId ? await featureEnabled(flag, { organizationId }, deps) : false;
    }
    const checks = await Promise.all(
      auth.memberships.map(({ organizationId }) =>
        featureEnabled(flag, { organizationId }, deps).catch(() => false),
      ),
    );
    return checks.some(Boolean);
  } catch {
    return false;
  }
}

export async function sessionIssueToolsForCaller(
  auth: McpAuthContext,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<SessionIssueTools> {
  const [sessionIssues, issueArchive, sessionIssueAgent] = await Promise.all([
    enabledForCaller(SWITCHES.sessionIssues, auth, deps),
    enabledForCaller(SWITCHES.issueArchive, auth, deps),
    enabledForCaller(SWITCHES.sessionIssueAgent, auth, deps),
  ]);
  return { sessionIssues, issueArchive, sessionIssueAgent };
}

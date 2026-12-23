import type { Organization } from "@/lib/platform/organizations";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { sentimentAnalysisEnabled } from "@/lib/readings/trace-signals/outcomes/gate";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import {
  sessionIssueAgentEnabled,
  sessionIssueReadsEnabled,
} from "@/lib/views/health/issue-judge/gate";
import {
  healthOneIssueListEnabled,
  issueArchiveEnabled,
  sessionIssueCoverageEnabled,
  sessionIssuesEnabled,
  sessionIssueWaitsEnabled,
} from "@/lib/views/health/session-issues/gate";
import { loadProblemsPage } from "@/lib/views/health/session-issues/page-load";
import { DEFAULT_PROBLEMS_QUERY } from "@/lib/views/health/session-issues/paths";
import { loadTaskIssues, type TaskIssuesReport, type TaskIssuesRequest } from "./load";

/**
 * The matched tasks for a reader that has no list yet (MCP), with the list
 * read exactly as Agent health reads it, so both name the same issues.
 */

/** What Agent health's list is read with, by the switches of the project's organization. */
export async function issueListOptions(organization: Organization) {
  const [skipWaits, coverage, archive, reads, agentWork, whereabouts] = await Promise.all([
    sessionIssueWaitsEnabled(organization),
    sessionIssueCoverageEnabled(organization),
    issueArchiveEnabled(organization),
    sessionIssueReadsEnabled(organization),
    sessionIssueAgentEnabled(organization),
    sentimentAnalysisEnabled(organization),
  ]);
  return { skipWaits, coverage, archive, reads, agentWork, whereabouts };
}

/** Whether tasks are matched to issues: with both `sessionIssues` and `sentimentAnalysis` on. */
export async function taskIssuesEnabled(organization: Organization): Promise<boolean> {
  const on = await Promise.all([
    healthOneIssueListEnabled(organization),
    sessionIssuesEnabled(organization),
    sentimentAnalysisEnabled(organization),
  ]);
  return on.every(Boolean);
}

export interface TaskIssuesReadRequest {
  projectId: string;
  organization: Organization;
  windowDays: WindowDays;
  /** Whether the reader may read captured text. */
  mayRead: boolean;
  withExamples?: boolean;
  now: Date;
  /** The list, when the caller read it as Agent health does; read here when absent. */
  page?: TaskIssuesRequest["page"];
}

/** Null with a switch off, with no session in the window, or when it can't be read: the caller then leaves it out. */
export function readTaskIssues(request: TaskIssuesReadRequest): Promise<TaskIssuesReport | null> {
  const { organization, page: given, ...rest } = request;
  return loadOrFallback<TaskIssuesReport | null>({
    operation: "mcp_task_issues",
    distinctId: `project:${request.projectId}`,
    fallback: null,
    load: async () => {
      if (!(await taskIssuesEnabled(organization))) return null;
      if (given) return loadTaskIssues({ ...rest, page: given });
      const page = await loadProblemsPage({
        projectId: request.projectId,
        query: { ...DEFAULT_PROBLEMS_QUERY, days: request.windowDays },
        now: request.now,
        ...(await issueListOptions(organization)),
      });
      return page.state === "ready" ? loadTaskIssues({ ...rest, page }) : null;
    },
  });
}

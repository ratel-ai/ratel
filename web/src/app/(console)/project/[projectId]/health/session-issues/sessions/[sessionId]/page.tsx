import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Callout } from "@ratel/design-system/states";
import { notFound, redirect } from "next/navigation";
import { SESSION_ISSUES_TITLE } from "@/components/console/session-issues/copy";
import { IssueStory } from "@/components/console/session-issues/IssueStory";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import {
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { loadCatalogNames } from "@/lib/readings/trace-signals/signals/analysis-context";
import { parseWindowDays } from "@/lib/readings/trace-signals/view";
import { sessionIssuesEnabled } from "@/lib/views/health/session-issues/gate";
import {
  parseIssueParam,
  parseIssueTime,
  problemPeekHref,
  problemsHref,
} from "@/lib/views/health/session-issues/paths";
import {
  issueTimeWindow,
  loadSessionIssue,
  unavailableSessionIssue,
} from "@/lib/views/health/session-issues/session-marks";
import { agentHealthHref } from "@/lib/views/tasks/paths";

export const dynamic = "force-dynamic";
export const metadata = { title: "Session" };

const DAY_MS = 86_400_000;

/**
 * One session told around an issue (`cloud-health-session-issues`): opened
 * from an issue on Session issues, read from the session's own events around
 * the time the issue happened (`?at=`), so it shows whether or not the session
 * has turns. Nothing is stored.
 */
export default async function IssueSessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; sessionId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ projectId, sessionId }, query] = await Promise.all([params, searchParams]);
  const issueId = parseIssueParam(query.issue);
  if (!issueId || !isDbConfigured()) notFound();
  const { project, organization } = await getProjectScope(projectId);
  if (!(await sessionIssuesEnabled(organization))) notFound();
  const distinctId = `project:${project.id}`;
  const days = parseWindowDays(
    query.days,
    getAgentHealthLimits(organization).agentHealthWindowDays,
  );
  const at = parseIssueTime(query.at);
  // Around when the issue happened; without that, the window the issue was read over.
  const now = new Date();
  const window = at
    ? issueTimeWindow(at)
    : { from: new Date(now.getTime() - days * DAY_MS), to: now };
  const [marks, names] = await Promise.all([
    loadOrFallback({
      operation: "session_issue_story",
      distinctId,
      fallback: unavailableSessionIssue(issueId),
      load: () =>
        loadSessionIssue({ projectId: project.id, sessionId, issueId, window, days, now }),
    }),
    loadOrFallback({
      operation: "session_issue_story_names",
      distinctId,
      fallback: new Map<string, string>(),
      load: () =>
        withStatementTimeout((db) => loadCatalogNames(project.id, db), {
          operation: "session_issue_story_names",
          timeoutMs: supplementaryReadTimeoutMs(),
        }),
    }),
  ]);
  return (
    <Page>
      <PageHeader
        title="Session"
        crumbs={[
          { label: "Agent health", href: agentHealthHref(project.id) },
          { label: SESSION_ISSUES_TITLE, href: problemsHref(project.id, { days }) },
        ]}
        description={`Session ${sessionId}, told around the issue it was opened from.`}
      />
      <PageBody>
        <IssueStory
          projectId={project.id}
          marks={marks}
          backHref={problemPeekHref(project.id, { days }, issueId)}
          names={Object.fromEntries(names)}
        />
      </PageBody>
    </Page>
  );
}

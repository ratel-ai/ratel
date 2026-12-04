import { notFound } from "next/navigation";
import { SessionIssuesView } from "@/components/console/session-issues/SessionIssuesView";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { sentimentAnalysisEnabled } from "@/lib/readings/trace-signals/outcomes/gate";
import { windowOptionsForPlan } from "@/lib/readings/trace-signals/view";
import { sessionIssuesEnabled } from "@/lib/views/health/session-issues/gate";
import {
  loadProblemsPage,
  unavailableProblemsPage,
} from "@/lib/views/health/session-issues/page-load";
import { parseProblemsQuery, problemsHref } from "@/lib/views/health/session-issues/paths";
import { rootCausesHref } from "@/lib/views/traces/sentiment/page-paths";

export const dynamic = "force-dynamic";
export const metadata = { title: "Session issues" };

/**
 * Agent health, Session issues: what goes wrong inside sessions, found by
 * rules over the window's events on every load. Nothing is stored and no
 * model is called. The list, its order, the kind and the window all live in
 * the URL. 404 unless `healthSessionIssues` is on for the project's
 * organization.
 *
 * Owned (ADR-0004): the project comes from the console scope, and the switch
 * is the core's `healthSessionIssues` (`FF_HEALTH_SESSION_ISSUES`), off by
 * default. Each issue's fix, Agent health's own issues in the list and the
 * state of an applied fix are read with the session fixes, which are not in
 * yet: the page lists the session issues alone.
 */
export default async function SessionIssuesPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isDbConfigured()) notFound();
  const { projectId } = await params;
  const { project, organization } = await getProjectScope(projectId);
  if (!(await sessionIssuesEnabled(organization))) notFound();
  const limits = getAgentHealthLimits(organization);
  const query = parseProblemsQuery(await searchParams, limits.agentHealthWindowDays);

  const model = await loadOrFallback({
    operation: "session_issues_page",
    distinctId: `project:${project.id}`,
    fallback: unavailableProblemsPage(project.id, query),
    load: () => loadProblemsPage({ projectId: project.id, query }),
  });

  const windows = windowOptionsForPlan(limits.agentHealthWindowDays)
    .filter((option) => !option.locked)
    .map((option) => ({
      href: problemsHref(project.id, { ...query, days: option.days }),
      label: `${option.days} days`,
      active: option.days === query.days,
    }));

  // "Ended without an answer" is read with task completion: its Panel links to Root cause analysis where that is on.
  const rootCauses = (await sentimentAnalysisEnabled(organization))
    ? rootCausesHref(project.id, { days: query.days })
    : null;

  return (
    <SessionIssuesView
      model={model}
      windows={windows}
      now={new Date().toISOString()}
      rootCausesHref={rootCauses}
    />
  );
}

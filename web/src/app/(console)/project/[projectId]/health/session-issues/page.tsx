import { notFound } from "next/navigation";
import { SessionIssuesView } from "@/components/console/session-issues/SessionIssuesView";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { sentimentAnalysisEnabled } from "@/lib/readings/trace-signals/outcomes/gate";
import { windowOptionsForPlan } from "@/lib/readings/trace-signals/view";
import { sessionFixesEnabled } from "@/lib/views/fixes/gate";
import { loadFixes } from "@/lib/views/fixes/load";
import { measureFix } from "@/lib/views/fixes/session-effect";
import { type IssueFixLink, issueFixLinks } from "@/lib/views/health/session-issues/fix-links";
import { sessionIssuesEnabled } from "@/lib/views/health/session-issues/gate";
import {
  loadProblemsPage,
  unavailableProblemsPage,
} from "@/lib/views/health/session-issues/page-load";
import { parseProblemsQuery, problemsHref } from "@/lib/views/health/session-issues/paths";
import {
  type HealthIssueRows,
  healthIssueRows,
  loadHealthIssues,
} from "@/lib/views/health/session-issues/signal-rows";
import { listAppliedSessionIssues } from "@/lib/views/health/session-issues/stored";
import { rootCausesHref } from "@/lib/views/traces/sentiment/page-paths";

export const dynamic = "force-dynamic";
export const metadata = { title: "Session issues" };

/**
 * Agent health, Session issues: what goes wrong inside sessions, found by
 * rules over the window's events on every load. The page stores nothing and
 * no model is called. The list, its order, the kind and the window all live
 * in the URL. 404 unless `healthSessionIssues` is on for the project's
 * organization.
 *
 * Owned (ADR-0004): the project comes from the console scope, and the switch
 * is the core's `healthSessionIssues` (`FF_HEALTH_SESSION_ISSUES`), off by
 * default. Each issue's fix, Agent health's own issues in the list and the
 * state of an applied fix are read only with `provenFixes` on as well
 * (`sessionFixesEnabled`); off, the page lists the session issues alone and
 * makes none of those reads.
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
  const search = await searchParams;
  const query = parseProblemsQuery(search, limits.agentHealthWindowDays);
  const distinctId = `project:${project.id}`;
  const loadModel = () =>
    loadOrFallback({
      operation: "session_issues_page",
      distinctId,
      fallback: unavailableProblemsPage(project.id, query),
      load: () => loadProblemsPage({ projectId: project.id, query }),
    });

  // Fail closed: a switch that cannot be read leaves the page as it is without the session fixes.
  const withFixes = await sessionFixesEnabled(organization);
  const [model, fixLinks, healthIssues, applied] = withFixes
    ? await Promise.all([
        loadModel(),
        // Each issue's fix, as Fixes builds it. Not read, the issues are still listed, without their links.
        loadOrFallback<Record<string, IssueFixLink> | null>({
          operation: "session_issues_fix_links",
          distinctId,
          fallback: null,
          load: async () =>
            issueFixLinks(
              project.id,
              (await loadFixes({ projectId: project.id, organization, topics: false })).open,
            ),
        }),
        // Agent health's own issues, listed under the same groups. Not read, the session issues stand alone.
        loadOrFallback({
          operation: "session_issues_health_issues",
          distinctId,
          fallback: null,
          load: () => loadHealthIssues(project.id, organization),
        }),
        // Issues whose fix was marked applied, with what the readings since say. Not read, the list says nothing about them.
        loadOrFallback<Record<string, string>>({
          operation: "session_issues_applied_fixes",
          distinctId,
          fallback: {},
          load: async () =>
            Object.fromEntries(
              (await listAppliedSessionIssues(project.id)).map((one) => [
                `${one.issue.kind}:${one.issue.subjectKey}`,
                measureFix(one.baseline, one.after).label,
              ]),
            ),
        }),
      ])
    : ([await loadModel(), null, null, {}] as const);
  // One list: an issue of Agent health a session issue already tells is named in that issue's Panel, the rest are rows.
  const health: HealthIssueRows | null =
    healthIssues && model.state === "ready"
      ? healthIssueRows(project.id, healthIssues, model.list.rows)
      : null;
  // Agent health's own issues are listed only when asked for (`health=1`), or when a link opens one of them.
  const peek = Array.isArray(search.peek) ? search.peek[0] : search.peek;
  const showHealth =
    withFixes &&
    (search.health === "1" || (typeof peek === "string" && peek.startsWith("health:")));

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
      fixLinks={fixLinks}
      health={health}
      showHealth={showHealth}
      applied={applied}
    />
  );
}

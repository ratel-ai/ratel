import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { SessionIssuesSkeleton } from "@/components/console/session-issues/SessionIssuesSkeleton";
import {
  SESSION_ISSUES_DESCRIPTION,
  SESSION_ISSUES_TITLE,
  SessionIssuesBody,
} from "@/components/console/session-issues/SessionIssuesView";
import { LinkSwitch } from "@/components/console/settings/LinkSwitch";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { projectCrumb } from "@/lib/console/crumbs";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { windowOptionsForPlan } from "@/lib/readings/trace-signals/view";
import { sessionFixesEnabled } from "@/lib/views/fixes/gate";
import { loadFixes } from "@/lib/views/fixes/load";
import { measureFix } from "@/lib/views/fixes/session-effect";
import {
  sessionIssueAgentEnabled,
  sessionIssueJudgeEnabled,
  sessionIssueReadsEnabled,
} from "@/lib/views/health/issue-judge/gate";
import { loadArchivedHealthIssues } from "@/lib/views/health/session-issues/archived";
import { type IssueFixLink, issueFixLinks } from "@/lib/views/health/session-issues/fix-links";
import {
  healthOneIssueListEnabled,
  issueArchiveEnabled,
  sessionIssueCoverageEnabled,
  sessionIssuesEnabled,
  sessionIssueWaitsEnabled,
} from "@/lib/views/health/session-issues/gate";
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

export const metadata = { title: "Session issues" };

/**
 * Agent health, Session issues: what goes wrong inside sessions, found by
 * rules over the window's events on every load. The page stores nothing and
 * no model is called. The list, its order, the kind and the window all live
 * in the URL. 404 unless `sessionIssues` is on for the project's
 * organization.
 *
 * Owned (ADR-0004): the project comes from the console scope, and the switch
 * is the core's `sessionIssues` (`FF_SESSION_ISSUES`), off by
 * default. Each issue's fix, Agent health's own issues in the list and the
 * state of an applied fix are read only with `sessionIssues` on as well
 * (`sessionFixesEnabled`); off, the page lists the session issues alone and
 * makes none of those reads.
 *
 * Synchronous: the page draws its header (the window links in a small Suspense), then the body in
 * its own, so a click shows the header before any read.
 */
export default function SessionIssuesPage({ params, searchParams }: SessionIssuesPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title={SESSION_ISSUES_TITLE}
        crumbs={[projectCrumb("Agent health", undefined, "/health")]}
        description={SESSION_ISSUES_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-44" />}>
            {params.then(({ projectId }) => (
              <WindowLinks projectId={projectId} searchParams={searchParams} />
            ))}
          </Suspense>
        }
      />
      <PageBody>
        <Suspense fallback={<SessionIssuesSkeleton />}>
          {params.then(({ projectId }) => (
            <SessionIssuesPageContent projectId={projectId} searchParams={searchParams} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

type Search = Record<string, string | string[] | undefined>;

type SessionIssuesPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Search>;
};

type At = { projectId: string; searchParams: Promise<Search> };

/** The scope, the gates and the query, once per request: the header and the body read them. */
const readSessionIssuesScope = cache(async (projectId: string, searchParams: Promise<Search>) => {
  if (!(await dbConfigured())) notFound();
  const { project, organization } = await getProjectScope(projectId);
  if (!(await sessionIssuesEnabled(organization))) notFound();
  // With the grouped list, Agent health lists these issues: this page is gone.
  if (await healthOneIssueListEnabled(organization)) notFound();
  const limits = getAgentHealthLimits(organization);
  const search = await searchParams;
  return {
    project,
    organization,
    limits,
    search,
    query: parseProblemsQuery(search, limits.agentHealthWindowDays),
  };
});

async function WindowLinks({ projectId, searchParams }: At) {
  const { project, limits, query } = await readSessionIssuesScope(projectId, searchParams);
  const windows = windowOptionsForPlan(limits.agentHealthWindowDays)
    .filter((option) => !option.locked)
    .map((option) => ({
      href: problemsHref(project.id, { ...query, days: option.days }),
      label: `${option.days} days`,
      active: option.days === query.days,
    }));
  return windows.length > 1 ? <LinkSwitch label="Time window" options={windows} /> : null;
}

async function SessionIssuesPageContent({ projectId, searchParams }: At) {
  const { project, organization, search, query } = await readSessionIssuesScope(
    projectId,
    searchParams,
  );
  const distinctId = `project:${project.id}`;
  // Fail closed: a switch that cannot be read judges every tool's speed, as before.
  const skipWaits = await sessionIssueWaitsEnabled(organization);
  const coverage = await sessionIssueCoverageEnabled(organization);
  // Fail closed: off, nothing of archiving is read or shown.
  const archive = await issueArchiveEnabled(organization);
  // Fail closed: off, no finding of the issue judge is read and nothing a model wrote shows.
  const findings = await sessionIssueJudgeEnabled(organization);
  // Fail closed: off, no question a model read is listed.
  const reads = await sessionIssueReadsEnabled(organization);
  // Fail closed: off, nothing the Project Agent found or checked is read or shown.
  const agentWork = await sessionIssueAgentEnabled(organization);
  const loadModel = () =>
    loadOrFallback({
      operation: "session_issues_page",
      distinctId,
      fallback: unavailableProblemsPage(project.id, query),
      load: () =>
        loadProblemsPage({
          projectId: project.id,
          query,
          skipWaits,
          coverage,
          ...(archive ? { archive } : {}),
          ...(findings ? { findings } : {}),
          ...(reads ? { reads } : {}),
          ...(agentWork ? { agentWork } : {}),
        }),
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
  // Behind `sessionIssues`: Agent health's own issues are sorted in with the session issues and
  // always listed, read even without the session fixes. Off, the page is as before.
  const oneList = await healthOneIssueListEnabled(organization);
  const listedHealth =
    oneList && !withFixes
      ? await loadOrFallback({
          operation: "session_issues_health_issues",
          distinctId,
          fallback: null,
          load: () => loadHealthIssues(project.id, organization),
        })
      : healthIssues;
  // The one list reads each issue's fix as Agent health does, so a row shows the same next step on both pages.
  const listedFixLinks =
    oneList && !withFixes
      ? await loadOrFallback<Record<string, IssueFixLink> | null>({
          operation: "session_issues_fix_links",
          distinctId,
          fallback: null,
          load: async () =>
            issueFixLinks(
              project.id,
              (await loadFixes({ projectId: project.id, organization, topics: false })).open,
            ),
        })
      : fixLinks;
  // One list: an issue of Agent health a session issue already tells is named in that issue's Panel, the rest are rows.
  const health: HealthIssueRows | null =
    listedHealth && model.state === "ready"
      ? healthIssueRows(project.id, listedHealth, model.list.rows, { oneList })
      : null;
  // Agent health's own issues are listed only when asked for (`health=1`), or when a link opens one of them.
  const peek = Array.isArray(search.peek) ? search.peek[0] : search.peek;
  const showHealth =
    withFixes &&
    (search.health === "1" || (typeof peek === "string" && peek.startsWith("health:")));

  // Agent health's archived issues, for "Archived (N)". Not read, the page's own archived issues are still listed.
  const archivedHealth = archive
    ? await loadOrFallback({
        operation: "session_issues_archived_health",
        distinctId,
        fallback: [],
        load: () => loadArchivedHealthIssues(project.id),
      })
    : null;

  return (
    <SessionIssuesBody
      model={model}
      now={new Date().toISOString()}
      fixLinks={listedFixLinks}
      health={health}
      showHealth={showHealth}
      applied={applied}
      oneList={oneList}
      archivedHealth={archivedHealth}
    />
  );
}

import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { HALLUCINATIONS_DESCRIPTION } from "@/components/console/hallucinations/copy";
import { HallucinationsSkeleton } from "@/components/console/hallucinations/HallucinationsSkeleton";
import { HallucinationsView } from "@/components/console/hallucinations/HallucinationsView";
import { LinkSwitch } from "@/components/console/settings/LinkSwitch";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { loadPanelTurn } from "@/components/console/turn-panel/load";
import { insightsCrumbs } from "@/lib/console/crumbs";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { timed } from "@/lib/contracts/timing-spans";
import { dbConfigured } from "@/lib/platform/db/request";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { hallucinationDetectionEnabled } from "@/lib/readings/trace-signals/hallucinations/gate";
import { windowOptionsForPlan } from "@/lib/readings/trace-signals/view";
import { loadHallucinationsPage } from "@/lib/views/health/hallucinations/page-load";
import { unavailableHallucinationsPage } from "@/lib/views/health/hallucinations/page-model";
import {
  hallucinationsHref,
  parseHallucinationsQuery,
  parseHallucinationsWindow,
} from "@/lib/views/health/hallucinations/paths";

export const metadata = { title: "Hallucinations" };

type Search = Record<string, string | string[] | undefined>;

type HallucinationsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Search>;
};

type At = { projectId: string; searchParams: Promise<Search> };

/**
 * Agent health, Hallucinations: what the agent made up (a tool that does not
 * exist, an input that does not, work it said was done), by group with each
 * group's share, each kind opening its tools and its calls in Traces. 404
 * unless `hallucinationDetection` is on for the project's
 * organization. The window, the group and the open kind live in the URL.
 *
 * Owned (ADR-0004): the project comes from the console scope, and the switch is
 * the core's `hallucinationDetection` (`FF_HALLUCINATION_DETECTION`), off by default.
 *
 * Synchronous: the page draws its header (the window links in a small Suspense), then the body in
 * its own, so a click shows the header before any read.
 */
export default function HallucinationsPage({ params, searchParams }: HallucinationsPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Hallucinations"
        crumbs={insightsCrumbs()}
        description={HALLUCINATIONS_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-44" />}>
            {params.then(({ projectId }) => (
              <WindowLinks projectId={projectId} searchParams={searchParams} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<HallucinationsSkeleton />}>
          {params.then(({ projectId }) => (
            <HallucinationsBody projectId={projectId} searchParams={searchParams} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

/** The scope, the window and the query, once per request: the header and the body read them. */
const readHallucinationsScope = cache(async (projectId: string, searchParams: Promise<Search>) => {
  if (!(await dbConfigured())) notFound();
  const { project, organization } = await getProjectScope(projectId);
  if (!(await hallucinationDetectionEnabled(organization))) notFound();
  const search = await searchParams;
  const limits = getAgentHealthLimits(organization);
  return {
    project,
    organization,
    search,
    limits,
    windowDays: parseHallucinationsWindow(search.days, limits.agentHealthWindowDays),
    query: parseHallucinationsQuery(search),
  };
});

async function WindowLinks({ projectId, searchParams }: At) {
  const { project, limits, windowDays, query } = await readHallucinationsScope(
    projectId,
    searchParams,
  );
  const windows = windowOptionsForPlan(limits.agentHealthWindowDays)
    .filter((option) => !option.locked)
    .map((option) => ({
      href: hallucinationsHref(project.id, {
        days: option.days,
        group: query.group,
        kind: query.kind,
      }),
      label: `${option.days} days`,
      active: option.days === windowDays,
    }));
  return windows.length > 1 ? <LinkSwitch label="Time window" options={windows} /> : null;
}

async function HallucinationsBody({ projectId, searchParams }: At) {
  const { project, organization, search, windowDays, query } = await readHallucinationsScope(
    projectId,
    searchParams,
  );
  const now = new Date();
  const [model, turn] = await Promise.all([
    loadOrFallback({
      operation: "hallucinations_page",
      distinctId: `project:${project.id}`,
      fallback: unavailableHallucinationsPage(project.id, windowDays, query),
      load: () =>
        timed("hallucinations.page", () =>
          loadHallucinationsPage({ projectId: project.id, windowDays, query, now }),
        ),
    }),
    loadPanelTurn({
      projectId: project.id,
      organization,
      search,
      operation: "hallucinations_turn",
    }),
  ]);
  return <HallucinationsView model={model} now={now.toISOString()} turn={turn} />;
}

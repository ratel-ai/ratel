import { Page } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { SENTIMENT_DESCRIPTION } from "@/components/console/sentiment/copy";
import { SentimentSkeleton } from "@/components/console/sentiment/SentimentSkeleton";
import { SentimentView } from "@/components/console/sentiment/SentimentView";
import { LinkSwitch } from "@/components/console/settings/LinkSwitch";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { loadPanelTurn } from "@/components/console/turn-panel/load";
import { insightsCrumbs } from "@/lib/console/crumbs";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { windowOptionsForPlan } from "@/lib/readings/trace-signals/view";
import { loadRootCauses, loadSentimentPage } from "@/lib/views/traces/sentiment/page-load";
import { unavailableSentimentPage } from "@/lib/views/traces/sentiment/page-model";
import {
  parseRootCauseQuery,
  parseSentimentQuery,
  parseSentimentWindow,
  sentimentHref,
} from "@/lib/views/traces/sentiment/page-paths";
import { sentimentPageScope } from "@/lib/views/traces/sentiment/page-scope";

export const metadata = { title: "Sentiment" };

type SentimentAnalysisPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Traces, Sentiment analysis (RC-357): how people took the agent's work, by
 * task status, cause, intent and day. 404 unless `sentimentAnalysis`
 * is on for the project's organization. Window and filters live in the URL.
 *
 * Owned (ADR-0004): the project comes from the console scope, and the switch is
 * the core's `sentimentAnalysis` (`FF_SENTIMENT_ANALYSIS`), off by default.
 *
 * Synchronous: the page draws its header (the time windows the plan allows in a small Suspense),
 * then the body in its own, so a click shows the header before any read.
 */
export default function SentimentAnalysisPage({
  params,
  searchParams,
}: SentimentAnalysisPageProps) {
  const address = Promise.all([params, searchParams]).then(
    ([{ projectId }, search]): SentimentAddress => ({ projectId, search }),
  );
  return (
    <Page>
      <ConsoleHeader
        title="Sentiment"
        crumbs={insightsCrumbs()}
        description={SENTIMENT_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-7 w-48" />}>
            {address.then((sentiment) => (
              <SentimentWindows {...sentiment} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<SentimentSkeleton />}>
        {address.then((sentiment) => (
          <SentimentBody {...sentiment} />
        ))}
      </Suspense>
    </Page>
  );
}

type SentimentAddress = {
  projectId: string;
  search: Record<string, string | string[] | undefined>;
};

/** The project and its organization, once per request (React `cache`); not found while off. */
const readScope = cache(async (projectId: string) => {
  const scope = await sentimentPageScope(projectId);
  if (!scope) notFound();
  return scope;
});

/** The page's window and filters, from the address and the plan's limits. */
function windowOf(
  organization: Parameters<typeof getAgentHealthLimits>[0],
  search: SentimentAddress["search"],
) {
  const limits = getAgentHealthLimits(organization);
  return {
    limits,
    windowDays: parseSentimentWindow(search.days, limits.agentHealthWindowDays),
    query: parseSentimentQuery(search),
  };
}

/** The time windows the plan allows, as links; none to pick from with one. */
async function SentimentWindows({ projectId, search }: SentimentAddress) {
  const { project, organization } = await readScope(projectId);
  const { limits, windowDays, query } = windowOf(organization, search);
  const windows = windowOptionsForPlan(limits.agentHealthWindowDays)
    .filter((option) => !option.locked)
    .map((option) => ({
      href: sentimentHref(project.id, {
        days: option.days,
        filters: query.filters,
        sort: query.sort,
      }),
      label: `${option.days} days`,
      active: option.days === windowDays,
    }));
  return windows.length > 1 ? <LinkSwitch label="Time window" options={windows} /> : null;
}

async function SentimentBody({ projectId, search }: SentimentAddress) {
  const { project, organization } = await readScope(projectId);
  const { windowDays, query } = windowOf(organization, search);
  const now = new Date();

  const model = await loadOrFallback({
    operation: "sentiment_page",
    distinctId: `project:${project.id}`,
    fallback: unavailableSentimentPage(project.id, windowDays, query),
    load: () => loadSentimentPage({ projectId: project.id, windowDays, query, now }),
  });

  // Root cause analysis, opened over this page: read only then.
  const rootCauseQuery = parseRootCauseQuery(search);
  const rootCauses = rootCauseQuery
    ? await loadOrFallback({
        operation: "sentiment_root_causes",
        distinctId: `project:${project.id}`,
        fallback: unavailableSentimentPage(project.id, windowDays, rootCauseQuery),
        load: () =>
          loadRootCauses({ projectId: project.id, windowDays, query: rootCauseQuery, now }),
      })
    : null;
  const turn = await loadPanelTurn({
    projectId: project.id,
    organization,
    search,
    operation: "sentiment_turn",
  });

  return (
    <SentimentView model={model} now={now.toISOString()} turn={turn} rootCauses={rootCauses} />
  );
}

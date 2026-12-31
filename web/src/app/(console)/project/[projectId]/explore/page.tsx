import { Page, PageBody } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { TaskNamesProvider } from "@/components/console/dashboards/TaskNamesProvider";
import {
  ExploreActionsSkeleton,
  ExploreSkeleton,
} from "@/components/console/explore/ExploreSkeleton";
import { ExploreView } from "@/components/console/explore/ExploreView";
import { PropertyChoicesProvider } from "@/components/console/properties/PropertyChoicesProvider";
import { ScorerPickerProvider } from "@/components/console/scorers/ScorerPickerProvider";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import {
  HeaderActions,
  HeaderActionsProvider,
  HeaderActionsSlot,
} from "@/components/console/shell/HeaderActionsSlot";
import type { TimeWindow } from "@/components/console/traces/TracesHeader";
import { withProjectLogContext } from "@/lib/platform/project-log-context";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { logTimed } from "@/lib/platform/timed-log";
import { searchFromParams } from "@/lib/synthesis/traces/v2/filters";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";
import { loadWidgets } from "@/lib/views/dashboards/data";
import { filtersProblem, shownFilters } from "@/lib/views/dashboards/filters";
import { EXACT_RANGE, wholeDays } from "@/lib/views/dashboards/links";
import { parseWidget } from "@/lib/views/dashboards/parse-widget";
import { rangeProblem, resolveWidgetRange } from "@/lib/views/dashboards/range";
import { listDashboards } from "@/lib/views/dashboards/store";
import { panelsOfAddress } from "@/lib/views/explore/state";
import { loadWidgetForm } from "../dashboards/form-data";
import { resolveExplorePage } from "./context";

export const metadata = { title: "Explore" };

type ScopedExplorePageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<TraceListSearchParams>;
};

/**
 * One to four panels over the filters and the time window in the URL. Nothing is stored. Each load
 * logs one `explore_page_load` line: the organization, the project, the panels that failed, the
 * status and the time.
 *
 * Synchronous: the page draws its header, then the panels in a Suspense, so a click shows the
 * header before any read. The header's actions (the time window, Add panel) act on the panels the
 * body holds: the body draws them into the header's slot once it has loaded.
 */
export default function ScopedExplorePage({ params, searchParams }: ScopedExplorePageProps) {
  return (
    <Page>
      <HeaderActionsProvider>
        <ConsoleHeader
          title="Explore"
          actions={<HeaderActionsSlot fallback={<ExploreActionsSkeleton />} />}
        />
        <Suspense fallback={<ExploreSkeleton />}>
          {params.then(({ projectId }) => (
            <ExploreBody projectId={projectId} searchParams={searchParams} />
          ))}
        </Suspense>
      </HeaderActionsProvider>
    </Page>
  );
}

async function ExploreBody({
  projectId,
  searchParams,
}: {
  projectId: string;
  searchParams: Promise<TraceListSearchParams>;
}) {
  return withProjectLogContext(projectId, () =>
    logTimed(
      "explore_page_load",
      { project_id: projectId },
      () => renderExplorePage(projectId, searchParams),
      ({ outcome }) => outcome,
    ).then(({ page }) => page),
  );
}

async function renderExplorePage(
  requestedProjectId: string,
  searchParams: Promise<TraceListSearchParams>,
) {
  const page = await resolveExplorePage(requestedProjectId);
  if (!page)
    return {
      outcome: { panels: 0, database: false },
      page: (
        <PageBody wide>
          {/* No panels to act on: the header's slot drops its placeholder. */}
          <HeaderActions>{null}</HeaderActions>
          <DatabaseUnavailableNotice>
            Explore becomes available once setup finishes.
          </DatabaseUnavailableNotice>
        </PageBody>
      ),
    };
  const { projectId } = page;
  const now = new Date();
  const search = await searchParams;
  const range = resolveWidgetRange(search, now);
  const days = wholeDays(range);
  const address = searchFromParams(search);
  const filters = shownFilters(address, {});
  // Null: the panels are in the fragment, which only the browser has.
  const decoded = panelsOfAddress(address, null);
  const badRange = rangeProblem(search);
  const problem =
    badRange ??
    (decoded && !decoded.ok
      ? decoded.error
      : filtersProblem(decoded?.panels.map(({ query }) => query) ?? [], filters));
  const panels = decoded?.ok && !problem ? decoded.panels : [];
  const [results, { facets, scorers, properties, usage, taskNames }, dashboards] =
    await Promise.all([
      loadWidgets(projectId, panels, { ...range, filter: filters, content: "allowed" }),
      loadWidgetForm(projectId, range),
      loadOrFallback({
        operation: "explore_dashboards",
        distinctId: `project:${projectId}`,
        fallback: [],
        load: () => listDashboards(projectId),
      }),
    ]);
  const outcome = {
    panels: panels.length,
    panels_failed: results.filter((result) => result === null).length,
    panels_refused: results.filter((result) => result?.kind === "refused").length,
  };
  const view = (
    <ScorerPickerProvider projectId={projectId} data={scorers}>
      <PropertyChoicesProvider projectId={projectId} choices={properties} usage={usage}>
        <TaskNamesProvider names={taskNames}>
          <ExploreView
            projectId={projectId}
            served={panels.map((widget, index) => ({
              widget,
              // One that is not complete has not been read.
              result: parseWidget(widget).ok ? results[index] : undefined,
            }))}
            problem={problem}
            filters={filters}
            facets={facets}
            dashboards={dashboards.map(({ id, name }) => ({ id, name }))}
            range={{ preset: range.preset, from: range.from, to: range.to }}
            timeWindow={{
              preset:
                range.preset === EXACT_RANGE ? "custom" : (range.preset as TimeWindow["preset"]),
              ...days,
              today: now.toISOString().slice(0, 10),
            }}
          />
        </TaskNamesProvider>
      </PropertyChoicesProvider>
    </ScorerPickerProvider>
  );
  return { outcome, page: view };
}

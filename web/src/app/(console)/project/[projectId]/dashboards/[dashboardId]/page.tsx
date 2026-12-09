import { notFound } from "next/navigation";
import { Suspense } from "react";
import { DashboardFormProviders } from "@/components/console/dashboards/DashboardFormProviders";
import { DashboardSkeleton } from "@/components/console/dashboards/DashboardsSkeletons";
import { DashboardView } from "@/components/console/dashboards/DashboardView";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { timed } from "@/lib/contracts/timing-spans";
import { parseProjectUuid } from "@/lib/platform/projects/queries";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { searchFromParams } from "@/lib/synthesis/traces/v2/filters";
import { resolveTraceRange, type TraceListSearchParams } from "@/lib/synthesis/traces/view";
import { askConfigured } from "@/lib/views/ask/model";
import { BUILT_BY_ASK_PARAM } from "@/lib/views/ask/outcome";
import { askLeftOut } from "@/lib/views/ask/store";
import { loadEachWidget } from "@/lib/views/dashboards/data";
import { filtersProblem, shownFilters } from "@/lib/views/dashboards/filters";
import { ADD_SCORER_PARAM } from "@/lib/views/dashboards/links";
import { getDashboard } from "@/lib/views/dashboards/store";
import { isWidget } from "@/lib/views/dashboards/stored-widget";
import { scorerWidget } from "@/lib/views/dashboards/widget";
import { dashboardsScope } from "../context";
import { loadWidgetForm } from "../form-data";

export const metadata = { title: "Dashboard" };

type ScopedDashboardPageProps = {
  params: Promise<{ projectId: string; dashboardId: string }>;
  searchParams: Promise<
    TraceListSearchParams & {
      [ADD_SCORER_PARAM]?: string | string[];
      [BUILT_BY_ASK_PARAM]?: string | string[];
    }
  >;
};

/**
 * One dashboard over the time window in the URL.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function ScopedDashboardPage(props: ScopedDashboardPageProps) {
  return (
    <Suspense fallback={<DashboardSkeleton />}>
      <ScopedDashboardPageContent {...props} />
    </Suspense>
  );
}

async function ScopedDashboardPageContent({ params, searchParams }: ScopedDashboardPageProps) {
  const { projectId, dashboardId } = await params;
  const scope = await dashboardsScope(projectId);
  if (!scope)
    return (
      <DatabaseUnavailable title="Dashboard">
        Dashboards become available once setup finishes.
      </DatabaseUnavailable>
    );
  const id = parseProjectUuid(dashboardId);
  const dashboard = id
    ? await timed("dashboard.read", () => getDashboard(scope.project.id, id))
    : null;
  if (!dashboard) notFound();

  const now = new Date();
  const search = await searchParams;
  // The saved range, unless the address has one.
  const ownRange = search.range || search.from || search.to;
  const range = resolveTraceRange(
    ownRange ? search : { ...search, range: dashboard.range ?? undefined },
    now,
  );
  const filters = shownFilters(searchFromParams(search), dashboard.filters);
  const problem = filtersProblem(
    dashboard.widgets.filter(isWidget).map(({ query }) => query),
    filters,
  );
  // Nothing below is awaited before the frame but what decides it: each widget's numbers and the
  // form data stream in on their own, through the same reads as before.
  const results = loadEachWidget(scope.project.id, problem ? [] : dashboard.widgets, {
    ...range,
    filter: filters,
  });
  // The span still times every widget's read together.
  void timed("dashboard.widgets", () => Promise.allSettled(results), {
    attributes: { "dashboard.widgets": dashboard.widgets.length },
  });
  const form = timed("dashboard.form", () => loadWidgetForm(scope.project.id, range));
  form.catch(() => {});
  // A dashboard an ask built names the widgets the ask left out.
  const builtBy = parseProjectUuid(String(search[BUILT_BY_ASK_PARAM] ?? ""));
  const [readOnly, leftOut, added] = await Promise.all([
    isRestrictedBySupportSession(),
    builtBy ? askLeftOut(scope.project.id, builtBy) : null,
    // A scorer's page starts a new widget from it: that page waits for the scorers.
    search[ADD_SCORER_PARAM]
      ? form.then(({ scorers }) =>
          scorers?.scorers.find(({ id }) => id === search[ADD_SCORER_PARAM]),
        )
      : undefined,
  ]);
  return (
    <DashboardFormProviders projectId={scope.project.id} form={form}>
      <DashboardView
        readOnly={readOnly}
        ask={askConfigured()}
        leftOut={leftOut ?? []}
        draft={added ? scorerWidget(added) : null}
        projectId={scope.project.id}
        dashboard={{
          id: dashboard.id,
          name: dashboard.name,
          defaults: { filters: dashboard.filters, range: dashboard.range },
        }}
        filters={filters}
        problem={problem}
        widgets={dashboard.widgets.map((widget, index) => ({
          widget,
          result: results[index] ?? null,
        }))}
        facets={form.then(({ facets }) => facets)}
        timeWindow={{
          preset: range.preset,
          from: range.from,
          to: range.to,
          today: now.toISOString().slice(0, 10),
        }}
      />
    </DashboardFormProviders>
  );
}

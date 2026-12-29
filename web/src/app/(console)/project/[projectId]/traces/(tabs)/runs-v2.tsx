import { RunsView } from "@/components/console/traces/RunsView";
import type { TracesEmptyKind } from "@/components/console/traces/TracesEmpty";
import { TracesUnavailable } from "@/components/console/traces/TracesUnavailable";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { requestNow } from "@/lib/console/request-now";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { type TraceHistory, traceHistoryOf } from "@/lib/console/scope/trace-history";
import { dbConfigured } from "@/lib/platform/db/request";
import {
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { unifiedRunStatusEnabled } from "@/lib/readings/trace-signals/run-status-gate";
import { RANGE_PRESETS } from "@/lib/synthesis/dashboard";
import { createExperimentService } from "@/lib/synthesis/experiments/service";
import type { ExperimentMode, ExperimentSummary } from "@/lib/synthesis/experiments/types";
import { calibrationDetailPath } from "@/lib/synthesis/traces/calibration-view";
import { createExperimentQueries } from "@/lib/synthesis/traces/experiment-queries";
import { selectExperimentBanner } from "@/lib/synthesis/traces/experiment-view";
import {
  EMPTY_TRACE_FACETS,
  getTraceAggregates,
  getTracesIngestDiagnostics,
  listTraces,
  type TraceAggregateSummary,
} from "@/lib/synthesis/traces/queries";
import { getTraceFilterFacets } from "@/lib/synthesis/traces/trace-filters";
import {
  hasFilters,
  presetCovering,
  searchFromParams,
  traceFilterFromSearch,
  withoutRollupFilters,
} from "@/lib/synthesis/traces/v2/filters";
import {
  limitTraceParams,
  withHistory,
  withinHistory,
} from "@/lib/synthesis/traces/v2/history-limit";
import { runStats } from "@/lib/synthesis/traces/v2/runs";
import { traceTimeWindow } from "@/lib/synthesis/traces/v2/time-range";
import {
  buildVolumeModel,
  clipVolumeModel,
  needsHourlyVolume,
} from "@/lib/synthesis/traces/v2/volume";
import {
  resolveTraceListView,
  resolveTraceRange,
  serializeTraceCursor,
  type TraceListSearchParams,
} from "@/lib/synthesis/traces/view";
import { resolveWidgetRange } from "@/lib/views/dashboards/range";
import { exploreTracesHref } from "@/lib/views/explore/links";
import { withReleaseSideFilter } from "@/lib/views/traces/release-side-filter";
import { loadRunRows } from "@/lib/views/traces/run-rows";
import { traceProfileFor } from "@/lib/views/traces/trace-profile";

const EXPERIMENT_MODE: Readonly<Record<ExperimentMode, string>> = {
  split: "Runs in this window are split between its variants.",
  shadow: "A comparison variant runs alongside each run in this window.",
  mixed: "Runs in this window are split between its variants and compared.",
};

// RC-790: the Agent and MCP server filters. Always on here: the core has no
// `cloud-project-entities` flag.
const FILTER_OPTIONS = { entities: true };

/**
 * The Turns header's right side, from the address alone (no read): the tab's window for the time
 * range picker, and the same turns in Explore.
 */
export function runsHeader(
  projectId: string,
  searchParams: TraceListSearchParams,
  now: Date,
  history: TraceHistory | null,
) {
  const { params, search, timeWindow } = runsTab(searchParams, now, history);
  return {
    timeWindow,
    exploreHref: exploreTracesHref(projectId, search, resolveWidgetRange(params, now)),
  };
}

/** The tab's address within the organization's history, for the header and the body alike. */
export function runsTab(
  searchParams: TraceListSearchParams,
  now: Date,
  history: TraceHistory | null,
) {
  const { params, limited } = limitTraceParams(
    { ...searchParams, peek: undefined },
    history?.days ?? null,
    now,
  );
  const search = searchFromParams(params);
  const view = resolveTraceListView(paramsOf(withoutRollupFilters(search, FILTER_OPTIONS)), now);
  const timeWindow = withHistory(traceTimeWindow(params, view.range, now), history, limited, now);
  return { params, search, view, timeWindow };
}

/**
 * The v2 Runs page's data. The same reads the v1 page makes (the trace list,
 * the filtered aggregate, the facets, the experiment banner), with the
 * aggregate's volume hourly for short windows and two extra bounded reads for
 * the page's tools and asks. Each supplementary read degrades on its own and
 * says so on the page: a failed aggregate is never shown as zero.
 */
export async function RunsPageV2({
  projectId,
  searchParams,
}: {
  projectId: string;
  searchParams: TraceListSearchParams;
}) {
  if (!(await dbConfigured())) return <TracesUnavailable />;
  const { project, organization } = await getProjectScope(projectId);

  const now = requestNow();
  const history = traceHistoryOf(organization);
  const { search, view, timeWindow } = runsTab(searchParams, now, history);
  // RC-506: Turns filters on the per-trace rollup. Its parameters never reach
  // the span-scan options.
  const filterOptions = FILTER_OPTIONS;
  view.queryOptions = {
    ...view.queryOptions,
    // RAT-2231: Before or After a picked release reads the project's releases.
    traces: await withReleaseSideFilter(
      project.id,
      search,
      traceFilterFromSearch(search, filterOptions),
    ),
  };
  const distinctId = `project:${project.id}`;
  const timeoutMs = supplementaryReadTimeoutMs();
  const hourly = needsHourlyVolume(view.range.days.length);
  // RP-1797: the shared failed-run rule, for the project's organization.
  const unified = await unifiedRunStatusEnabled({
    organizationId: organization.id,
    projectId: project.id,
  });

  const [page, facets, aggregate, experiments, profile] = await Promise.all([
    withStatementTimeout(
      (db) =>
        listTraces(
          project.id,
          { ...view.queryOptions, ...(unified ? { unifiedRunStatus: true } : {}) },
          db,
        ),
      {
        operation: "trace_list",
      },
    ),
    loadOrFallback({
      operation: "trace_facets",
      distinctId,
      fallback: EMPTY_TRACE_FACETS,
      load: () =>
        withStatementTimeout(
          async (db) => ({
            ...EMPTY_TRACE_FACETS,
            ...(await getTraceFilterFacets(
              project.id,
              { since: view.range.since, until: view.range.until },
              db,
              undefined,
              // RAT-2217: the Release and Commit filters offer the window's releases and commits.
              { ...filterOptions, releases: true },
            )),
          }),
          { operation: "trace_facets", timeoutMs },
        ),
    }),
    loadOrFallback<TraceAggregateSummary | null>({
      operation: "trace_filtered_aggregates",
      distinctId,
      fallback: null,
      load: () =>
        withStatementTimeout(
          (db) =>
            getTraceAggregates(
              project.id,
              {
                ...view.queryOptions,
                since: view.range.since,
                until: view.range.until,
                volumeBucket: hourly ? "hour" : "day",
                ...(unified ? { unifiedRunStatus: true } : {}),
              },
              db,
            ),
          { operation: "trace_filtered_aggregates", timeoutMs },
        ),
    }),
    loadOrFallback({
      operation: "trace_experiments",
      distinctId,
      fallback: [] as ExperimentSummary[],
      load: () =>
        withStatementTimeout(
          (db) =>
            createExperimentService(createExperimentQueries(db)).listExperiments(project.id, {
              since: view.range.since,
              until: view.range.until,
            }),
          { operation: "trace_experiments", timeoutMs },
        ),
    }),
    // ADR-0020: what content the traces hold, for the Run panel; null when unreadable.
    traceProfileFor(project.id),
  ]);

  const { rows, detailsUnavailable } = await loadRunRows(project.id, page.items, unified);

  let empty: TracesEmptyKind | null = null;
  let latestRunAt: string | null = null;
  if (page.items.length === 0 && !view.queryOptions.cursor) {
    if (hasFilters("rollup", search, filterOptions)) {
      empty = "filtered";
    } else {
      const diagnostics = await getTracesIngestDiagnostics(project.id);
      latestRunAt = withinHistory(diagnostics.latestSpanAt, history?.days ?? null, now);
      empty = !diagnostics.hasSpans
        ? diagnostics.hasEvents
          ? "events-only"
          : "no-telemetry"
        : "outside-window";
    }
  }
  // Nothing sent yet: the empty state points at the key onboarding made, or asks for one.
  const hasApiKey = empty === "no-telemetry" && (await hasUsableApiKey(project.id));
  const wider = presetCovering(
    latestRunAt,
    view.range.preset,
    (preset) => resolveTraceRange({ range: preset }, now).from,
  );

  const running = selectExperimentBanner(experiments, view.filters.experiment);
  const experiment = running
    ? {
        name: running.name,
        description: EXPERIMENT_MODE[running.mode],
        href: `${calibrationDetailPath(`/project/${project.id}/calibration`, running.name)}${windowQuery(view.range)}`,
      }
    : null;

  return (
    <RunsView
      projectId={project.id}
      profile={profile}
      now={now.toISOString()}
      timeWindow={timeWindow}
      rows={rows}
      stats={aggregate ? runStats(aggregate) : null}
      volume={
        aggregate
          ? // RTL-25: the chart covers the window itself, not the whole days around it.
            clipVolumeModel(
              buildVolumeModel({
                from: view.range.from,
                to: view.range.to,
                points: aggregate.volume,
              }),
              view.range.since,
              view.range.until,
            )
          : null
      }
      detailsUnavailable={detailsUnavailable}
      facets={facets}
      filterTab="rollup"
      entities={filterOptions.entities}
      sort={{ id: view.filters.sort, direction: view.filters.direction }}
      nextCursor={
        page.hasMore && page.nextCursor ? serializeTraceCursor(page.nextCursor, view.filters) : null
      }
      paged={Boolean(view.queryOptions.cursor)}
      empty={empty}
      hasApiKey={hasApiKey}
      latestRunAt={latestRunAt}
      widerPreset={
        wider
          ? {
              id: wider,
              label: RANGE_PRESETS.find((preset) => preset.id === wider)?.label ?? wider,
            }
          : null
      }
      experiment={experiment}
    />
  );
}

function paramsOf(search: string): TraceListSearchParams {
  const params: Record<string, string | string[]> = {};
  for (const [key, value] of new URLSearchParams(search.slice(1))) {
    const current = params[key];
    params[key] = current === undefined ? value : [current, value].flat();
  }
  return params as TraceListSearchParams;
}

function windowQuery(range: { preset: string; from: string; to: string }): string {
  return range.preset === "custom"
    ? `?range=custom&from=${range.from}&to=${range.to}`
    : `?range=${range.preset}`;
}

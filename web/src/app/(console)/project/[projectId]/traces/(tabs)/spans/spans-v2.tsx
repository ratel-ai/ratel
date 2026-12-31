import { SpansView } from "@/components/console/traces/SpansView";
import type { TracesEmptyKind } from "@/components/console/traces/TracesEmpty";
import { TracesUnavailable } from "@/components/console/traces/TracesUnavailable";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { requestNow } from "@/lib/console/request-now";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { type TraceHistory, traceHistoryOf } from "@/lib/console/scope/trace-history";
import { dbConfigured } from "@/lib/platform/db/request";
import {
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { RANGE_PRESETS } from "@/lib/synthesis/dashboard";
import {
  AGENT_DIMENSIONS,
  agentDimensionFiltersOf,
  isAgentDimension,
} from "@/lib/synthesis/traces/agent-dimensions";
import {
  EMPTY_TRACE_FACETS,
  getTraceFacets,
  getTracesIngestDiagnostics,
  listOperations,
  listSpans,
  type OperationAggregate,
  type OperationGroupBy,
  type SpanPage,
} from "@/lib/synthesis/traces/queries";
import {
  firstParam,
  groupedSpanOptions,
  hasFilters,
  presetCovering,
  searchFromParams,
} from "@/lib/synthesis/traces/v2/filters";
import {
  limitTraceParams,
  withHistory,
  withinHistory,
} from "@/lib/synthesis/traces/v2/history-limit";
import { traceTimeWindow } from "@/lib/synthesis/traces/v2/time-range";
import {
  resolveOperationsView,
  resolveSpanListView,
  resolveTraceRange,
  serializeSpanCursor,
  type TraceListSearchParams,
  toSpanSummaryView,
} from "@/lib/synthesis/traces/view";
import { resolveWidgetRange } from "@/lib/views/dashboards/range";
import { exploreTracesHref } from "@/lib/views/explore/links";

/** The Spans filters Explore reads the same way: model, service, environment and errors only. */
const EXPLORE_SHARED_FILTERS = ["facetModel", "facetService", "facetEnvironment", "errorOnly"];

/** Name, model and tool, and the coding-agent dimensions (AOBS-5). */
const GROUPS: ReadonlySet<string> = new Set(["name", "model", "tool", ...AGENT_DIMENSIONS]);

/**
 * The v2 Spans page's data: the v1 span list, or with `?groupBy=` the v1
 * operations aggregate (the Operations tab folded into Spans) under the same
 * filters as the list, plus the facets for "Add filter".
 */
export async function SpansPageV2({
  projectId,
  searchParams,
}: {
  projectId: string;
  searchParams: TraceListSearchParams;
}) {
  if (!(await dbConfigured())) return <TracesUnavailable />;
  const { project, organization } = await requireProjectScope(projectId);

  const now = requestNow();
  const history = traceHistoryOf(organization);
  const { params, view, timeWindow } = spansTab(searchParams, now, history);
  // The exact dimension filters of a group's drill-down. Not part of the
  // cursor's context: the list links carry them beside it.
  const dimensions = agentDimensionFiltersOf(params);
  const requestedGroup = firstParam(params.groupBy);
  const groupBy =
    requestedGroup && GROUPS.has(requestedGroup) ? (requestedGroup as OperationGroupBy) : null;
  const operationsView = groupBy ? resolveOperationsView(params, now) : null;
  const distinctId = `project:${project.id}`;
  const timeoutMs = supplementaryReadTimeoutMs();

  const [page, operations, facets] = await Promise.all([
    operationsView
      ? Promise.resolve<SpanPage>({ items: [], hasMore: false, nextCursor: null })
      : withStatementTimeout(
          (db) => listSpans(project.id, { ...view.queryOptions, ...dimensions }, db),
          {
            operation: "trace_spans",
          },
        ),
    operationsView
      ? withStatementTimeout(
          (db) =>
            listOperations(
              project.id,
              {
                ...groupedSpanOptions(operationsView.queryOptions, view.queryOptions),
                ...dimensions,
              },
              db,
            ),
          { operation: "trace_operations" },
        )
      : Promise.resolve<OperationAggregate[]>([]),
    loadOrFallback({
      operation: "trace_facets",
      distinctId,
      fallback: EMPTY_TRACE_FACETS,
      load: () =>
        withStatementTimeout(
          (db) => getTraceFacets(project.id, { ...view.queryOptions, ...dimensions }, db),
          {
            operation: "trace_facets",
            timeoutMs,
          },
        ),
    }),
  ]);

  const nothing = operationsView
    ? operations.length === 0
    : page.items.length === 0 && !view.queryOptions.cursor;
  let empty: TracesEmptyKind | null = null;
  let latestAt: string | null = null;
  let noDimensionValue = false;
  if (nothing) {
    if (hasFilters("spans", searchFromParams(params))) {
      empty = "filtered";
    } else {
      const diagnostics = await getTracesIngestDiagnostics(project.id);
      latestAt = withinHistory(diagnostics.latestSpanAt, history?.days ?? null, now);
      empty = !diagnostics.hasSpans
        ? diagnostics.hasEvents
          ? "events-only"
          : "no-telemetry"
        : "outside-window";
      // AOBS-5: the window has spans, and none carries the dimension grouped by.
      noDimensionValue =
        isAgentDimension(groupBy) &&
        diagnostics.latestSpanAt !== null &&
        new Date(diagnostics.latestSpanAt) >= view.range.since;
    }
  }
  const wider = presetCovering(
    latestAt,
    view.range.preset,
    (preset) => resolveTraceRange({ range: preset }, now).from,
  );

  // Nothing sent yet: the empty state points at the key onboarding made, or asks for one.
  const hasApiKey = empty === "no-telemetry" && (await hasUsableApiKey(project.id));

  return (
    <SpansView
      projectId={project.id}
      now={now.toISOString()}
      timeWindow={timeWindow}
      facets={facets}
      groupBy={groupBy}
      noDimensionValue={noDimensionValue}
      spans={page.items.map(toSpanSummaryView)}
      operations={operations}
      sort={
        operationsView
          ? { id: operationsView.filters.sort, direction: operationsView.filters.direction }
          : { id: view.filters.sort, direction: view.filters.direction }
      }
      nextCursor={
        page.hasMore && page.nextCursor ? serializeSpanCursor(page.nextCursor, view.filters) : null
      }
      paged={Boolean(view.queryOptions.cursor)}
      empty={empty}
      hasApiKey={hasApiKey}
      latestAt={latestAt}
      widerPreset={
        wider
          ? {
              id: wider,
              label: RANGE_PRESETS.find((preset) => preset.id === wider)?.label ?? wider,
            }
          : null
      }
    />
  );
}

/**
 * The Spans header's right side, from the address alone (no read): the tab's window for the time
 * range picker, and the same spans in Explore.
 */
export function spansHeader(
  projectId: string,
  searchParams: TraceListSearchParams,
  now: Date,
  history: TraceHistory | null,
) {
  const { params, timeWindow } = spansTab(searchParams, now, history);
  return {
    timeWindow,
    // Explore reads turn filters: only the filters that mean the same there carry over.
    exploreHref: exploreTracesHref(
      projectId,
      exploreSearch(searchFromParams(params)),
      resolveWidgetRange(params, now),
    ),
  };
}

/** The tab's address within the organization's history, for the header and the body alike. */
export function spansTab(
  searchParams: TraceListSearchParams,
  now: Date,
  history: TraceHistory | null,
) {
  const { params, limited } = limitTraceParams(
    { ...searchParams, peek: undefined },
    history?.days ?? null,
    now,
  );
  const view = resolveSpanListView(params, now);
  const timeWindow = withHistory(traceTimeWindow(params, view.range, now), history, limited, now);
  return { params, view, timeWindow };
}

function exploreSearch(search: string): string {
  const params = new URLSearchParams(search.replace(/^\?/, ""));
  const shared = new URLSearchParams();
  for (const key of EXPLORE_SHARED_FILTERS)
    for (const value of params.getAll(key)) shared.append(key, value);
  const text = shared.toString();
  return text ? `?${text}` : "";
}

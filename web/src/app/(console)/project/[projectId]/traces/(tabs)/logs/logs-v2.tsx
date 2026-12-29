import { LogsView } from "@/components/console/traces/LogsView";
import { TracesUnavailable } from "@/components/console/traces/TracesUnavailable";
import { requestNow } from "@/lib/console/request-now";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { type TraceHistory, traceHistoryOf } from "@/lib/console/scope/trace-history";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { listProjectEvents } from "@/lib/synthesis/traces/events-queries";
import {
  type EventListSearchParams,
  resolveEventListView,
  serializeEventCursor,
} from "@/lib/synthesis/traces/events-view";
import type { TraceFacetValue } from "@/lib/synthesis/traces/queries";
import { hasFilters, searchFromParams } from "@/lib/synthesis/traces/v2/filters";
import { limitTraceParams, withHistory } from "@/lib/synthesis/traces/v2/history-limit";
import { traceTimeWindow } from "@/lib/synthesis/traces/v2/time-range";
import { resolveWidgetRange } from "@/lib/views/dashboards/range";
import { exploreTracesHref } from "@/lib/views/explore/links";

/**
 * The v2 Logs page's data: the v1 log list. The search box's `name` filters
 * log names (v1's project-scoped Logs tab did the same with its shared name
 * field); an old `eventName` link still works.
 */
export async function LogsPageV2({
  projectId,
  searchParams,
}: {
  projectId: string;
  searchParams: EventListSearchParams;
}) {
  if (!(await dbConfigured())) return <TracesUnavailable />;
  const { project, organization } = await requireProjectScope(projectId);

  const now = requestNow();
  const history = traceHistoryOf(organization);
  const { params, view, timeWindow } = logsTab(searchParams, now, history);
  const page = await withStatementTimeout(
    (db) => listProjectEvents(project.id, view.queryOptions, db),
    {
      operation: "trace_events",
    },
  );

  return (
    <LogsView
      projectId={project.id}
      now={now.toISOString()}
      timeWindow={timeWindow}
      logs={page.items.map((item) => ({ ...item, occurredAt: item.occurredAt.toISOString() }))}
      experiments={experimentValues(
        page.items.flatMap((item) => (item.experimentName ? [item.experimentName] : [])),
      )}
      nextCursor={
        page.hasMore && page.nextCursor ? serializeEventCursor(page.nextCursor, view.filters) : null
      }
      paged={Boolean(view.queryOptions.cursor)}
      filtered={hasFilters("logs", searchFromParams(params))}
    />
  );
}

/**
 * The Logs header's right side, from the address alone (no read): the tab's window for the time
 * range picker, and Explore.
 */
export function logsHeader(
  projectId: string,
  searchParams: EventListSearchParams,
  now: Date,
  history: TraceHistory | null,
) {
  const { params, timeWindow } = logsTab(searchParams, now, history);
  return {
    timeWindow,
    // Explore reads spans: the logs' filters are not span filters, so only the window carries over.
    exploreHref: exploreTracesHref(projectId, "", resolveWidgetRange(params, now)),
  };
}

/** The tab's address within the organization's history, for the header and the body alike. */
export function logsTab(
  searchParams: EventListSearchParams,
  now: Date,
  history: TraceHistory | null,
) {
  const { params, limited } = limitTraceParams<EventListSearchParams>(
    { ...searchParams, peek: undefined },
    history?.days ?? null,
    now,
  );
  const view = resolveEventListView({ ...params, eventName: params.name ?? params.eventName }, now);
  const timeWindow = withHistory(traceTimeWindow(params, view.range, now), history, limited, now);
  return { params, view, timeWindow };
}

/** The experiments seen on this page, most frequent first: the "Add filter" values. */
function experimentValues(names: readonly string[]): TraceFacetValue[] {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((left, right) => right.count - left.count || (left.value < right.value ? -1 : 1));
}

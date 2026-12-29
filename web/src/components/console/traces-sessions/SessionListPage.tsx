import { TracesUnavailable } from "@/components/console/traces/TracesUnavailable";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { requestNow } from "@/lib/console/request-now";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { type TraceHistory, traceHistoryOf } from "@/lib/console/scope/trace-history";
import { timed } from "@/lib/contracts/timing-spans";
import { dbConfigured } from "@/lib/platform/db/request";
import {
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";
import { RANGE_PRESETS } from "@/lib/synthesis/dashboard";
import { getTracesIngestDiagnostics } from "@/lib/synthesis/traces/queries";
import {
  EMPTY_TRACE_FILTER_FACETS,
  getTraceFilterFacets,
} from "@/lib/synthesis/traces/trace-filters";
import {
  hasFilters,
  presetCovering,
  searchFromParams,
  traceFilterFromSearch,
} from "@/lib/synthesis/traces/v2/filters";
import {
  limitTimeWindow,
  limitTraceParams,
  withHistory,
} from "@/lib/synthesis/traces/v2/history-limit";
import {
  loadSessionListPage,
  type SessionListPage as SessionsPage,
} from "@/lib/synthesis/traces/v2/sessions-list";
import { traceTimeWindow } from "@/lib/synthesis/traces/v2/time-range";
import { resolveTraceRange } from "@/lib/synthesis/traces/view";
import {
  parseSessionsFilter,
  SESSIONS_FILTER_PARAM,
  type SessionsEmptyKind,
  sessionsEmptyKind,
} from "@/lib/synthesis/traces-sessions/view";
import { resolveWidgetRange } from "@/lib/views/dashboards/range";
import { exploreTracesHref } from "@/lib/views/explore/links";
import { askCopy, firstMessageFallback, readsAsRuns } from "@/lib/views/project-profile/copy";
import { withReleaseSideFilter } from "@/lib/views/traces/release-side-filter";
import { SessionListView } from "./SessionListView";

type SessionsSearchParams = { [SESSIONS_FILTER_PARAM]?: string | readonly string[] } & Readonly<
  Record<string, string | readonly string[] | undefined>
>;

const EPOCH = new Date(0);

/**
 * The Sessions header's right side, from the address alone (no read): the tab's window for the
 * time range picker, and the same sessions' turns in Explore.
 */
export function sessionsHeader(
  projectId: string,
  searchParams: SessionsSearchParams,
  now: Date,
  history: TraceHistory | null,
) {
  const { params, limited } = limitTraceParams(searchParams, history?.days ?? null, now);
  return {
    timeWindow: withHistory(
      traceTimeWindow(params, resolveTraceRange(params, now), now),
      history,
      limited,
      now,
    ),
    exploreHref: exploreTracesHref(
      projectId,
      searchFromParams(params),
      resolveWidgetRange(params, now),
    ),
  };
}

/**
 * The Sessions tab (RC-503): the first page of
 * sessions, newest last update first, under All or Failed, whose last activity is in the tab's
 * window (RTL-25). Further pages load
 * as the person scrolls (`/api/projects/:id/traces/sessions`).
 */
export async function SessionListPage({
  projectId,
  searchParams: asked,
}: {
  projectId: string;
  searchParams: SessionsSearchParams;
}) {
  if (!(await dbConfigured())) return <TracesUnavailable />;
  // Checked here too, as upstream does: the list shows each session's ask.
  const { project, organization } = await requireProjectScope(projectId);

  const now = requestNow();
  const history = traceHistoryOf(organization);
  const { params: searchParams, limited } = limitTraceParams(asked, history?.days ?? null, now);
  const filter = parseSessionsFilter(searchParams[SESSIONS_FILTER_PARAM]);
  // RTL-25: the tab's one window, the same interval for the list, the facets and the summary.
  const range = resolveTraceRange(searchParams, now);
  // RC-506: the property filters, matched on the per-trace rollup.
  const search = searchFromParams(searchParams);
  // RC-790: the Agent and MCP server filters. Always on here: the core has no
  // `cloud-project-entities` flag.
  const filterOptions = { entities: true };
  // RAT-2231: Before or After a picked release reads the project's releases.
  const traces = await withReleaseSideFilter(
    project.id,
    search,
    traceFilterFromSearch(search, filterOptions),
  );
  const distinctId = `project:${project.id}`;
  const [page, filterFacets, profile] = await Promise.all([
    // A failed list is null: the summary and the filters still show (each part fails on its own).
    timed("traces.sessions", () =>
      loadOrFallback<SessionsPage | null>({
        operation: "traces_session_list_page",
        distinctId,
        fallback: null,
        load: () =>
          loadSessionListPage(project.id, {
            filter,
            now,
            traces,
            since: range.since,
            until: range.until,
          }),
      }),
    ),
    timed("traces.facets", () =>
      loadOrFallback({
        operation: "trace_filter_facets",
        distinctId,
        fallback: EMPTY_TRACE_FILTER_FACETS,
        // The filters offer the values seen in the tab's window.
        load: () =>
          withStatementTimeout(
            (db) =>
              getTraceFilterFacets(
                project.id,
                { since: range.since, until: range.until },
                db,
                undefined,
                // RAT-2217: the Release and Commit filters offer the window's releases and commits.
                { ...filterOptions, releases: true },
              ),
            {
              operation: "trace_filter_facets",
              timeoutMs: supplementaryReadTimeoutMs(),
            },
          ),
      }),
    ),
    // ADR-0020: null with nothing read yet, and the list reads as a chat.
    projectProfileFor(project.id),
  ]);
  // RC-752: turns with no session read "No sessions yet", not "No turns yet".
  let empty: SessionsEmptyKind | null = null;
  let latestSessionAt: string | null = null;
  if (page && page.items.length === 0) {
    const filtered = hasFilters("rollup", search, filterOptions);
    const unfiltered = !filtered && filter !== "failed";
    const [diagnostics, latest] = unfiltered
      ? await Promise.all([
          timed("traces.diagnostics", () => getTracesIngestDiagnostics(project.id)),
          // RTL-25: the latest session in any window, so an empty window says so.
          loadOrFallback<SessionsPage | null>({
            operation: "traces_session_list_latest",
            distinctId,
            fallback: null,
            load: () =>
              loadSessionListPage(project.id, {
                filter,
                now,
                limit: 1,
                // The latest one in the history that can be opened.
                ...(history
                  ? {
                      since: limitTimeWindow({ since: EPOCH, until: now }, history.days, now).since,
                      until: now,
                    }
                  : {}),
              }),
          }),
        ])
      : [{ hasEvents: false, hasSpans: false }, null];
    latestSessionAt = latest?.items[0]?.lastActivityAt ?? null;
    empty = sessionsEmptyKind({
      filter,
      filtered,
      hasEvents: diagnostics.hasEvents,
      hasSpans: diagnostics.hasSpans,
      latestSessionAt,
      olderHidden: history !== null,
    });
  }
  const wider = presetCovering(
    latestSessionAt,
    range.preset,
    (preset) => resolveTraceRange({ range: preset }, now).from,
  );
  // Nothing sent yet: the empty state points at the key onboarding made, or asks for one.
  const hasApiKey = empty === "no-telemetry" && (await hasUsableApiKey(project.id));

  return (
    <SessionListView
      projectId={project.id}
      timeWindow={withHistory(traceTimeWindow(searchParams, range, now), history, limited, now)}
      latestAt={latestSessionAt}
      widerPreset={
        wider
          ? {
              id: wider,
              label: RANGE_PRESETS.find((preset) => preset.id === wider)?.label ?? wider,
            }
          : null
      }
      filter={filter}
      rows={page?.items ?? []}
      nextCursor={page?.nextCursor ?? null}
      unavailable={page === null}
      now={now.toISOString()}
      empty={empty}
      hasApiKey={hasApiKey}
      filterFacets={filterFacets}
      entities={filterOptions.entities}
      emptyMessage={firstMessageFallback(profile)}
      askNote={askCopy(profile)}
      asRuns={readsAsRuns(profile)}
    />
  );
}

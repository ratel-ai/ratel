import { type HistoryDays, limitTraceParams } from "@/lib/synthesis/traces/v2/history-limit";
import type { SessionListPage } from "@/lib/synthesis/traces/v2/sessions-list";
import { resolveTraceRange } from "@/lib/synthesis/traces/view";
import { type TracesSessionsRouteDeps, tracesSessionsResponse } from "./route";
import { type SummaryTimeframe, summaryTimeframeOf } from "./summary";
import { parseTracesTab, type TracesTab, type TracesTabSummary } from "./timeframe";
import { parseSessionsFilter, SESSIONS_FILTER_PARAM, type SessionsFilter } from "./view";

/**
 * What the two reads of the Traces tabs' own API do with their request: the window it asks for,
 * within the organization's history, then one read of the project.
 */

export interface TabSummaryRouteDeps extends TracesSessionsRouteDeps {
  loadSummary(
    projectId: string,
    tab: TracesTab,
    timeframe: SummaryTimeframe,
  ): Promise<TracesTabSummary>;
}

export function tabSummaryResponse(
  projectId: string,
  query: URLSearchParams,
  deps: TabSummaryRouteDeps,
): Promise<Response> {
  const tab = parseTracesTab(query.getAll("tab"));
  return tracesSessionsResponse(
    projectId,
    (id, _organizationId, historyDays) =>
      deps.loadSummary(id, tab, summaryTimeframeOf(query, new Date(), historyDays)),
    deps,
  );
}

export interface SessionsPageRouteDeps extends TracesSessionsRouteDeps {
  loadPage(
    projectId: string,
    asked: { filter: SessionsFilter; cursor: string | null; since: Date; until: Date },
  ): Promise<SessionListPage>;
}

export function sessionsPageResponse(
  projectId: string,
  query: URLSearchParams,
  deps: SessionsPageRouteDeps,
): Promise<Response> {
  const filter = parseSessionsFilter(query.getAll(SESSIONS_FILTER_PARAM));
  const cursor = query.get("cursor");
  return tracesSessionsResponse(
    projectId,
    // RTL-25: the same window as the first page; a session is in it by its last activity.
    (id, _organizationId, historyDays) =>
      deps.loadPage(id, { filter, cursor, ...listWindow(query, historyDays) }),
    deps,
  );
}

function listWindow(query: URLSearchParams, historyDays: HistoryDays) {
  const now = new Date();
  const asked = {
    range: query.get("range") ?? undefined,
    from: query.get("from") ?? undefined,
    to: query.get("to") ?? undefined,
  };
  const { since, until } = resolveTraceRange(limitTraceParams(asked, historyDays, now).params, now);
  return { since, until };
}

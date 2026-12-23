import { MAX_FILTER_BYTES } from "@/lib/contracts/filter-budget";
import type { MetricQuery } from "@/lib/contracts/query";
import { pack, unpack } from "@/lib/synthesis/traces/compact-json";
import { withClause } from "@/lib/synthesis/traces/trace-filter-clauses";
import type { AlertNotice } from "@/lib/views/alerts/notifier";
import {
  type AlertTraceCheck,
  alertTraceCheck,
  withoutCheck,
} from "@/lib/views/alerts/trace-check";
import { MAX_SEARCH_CHARS } from "@/lib/views/dashboards/filters";
import { type DashboardRange, EXACT_RANGE, widgetTracesHref } from "@/lib/views/dashboards/links";
import { filterConditions } from "@/lib/views/dashboards/metric-rql";
import { queryFilter, sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { explorePanelHref } from "@/lib/views/explore/links";

/** The Alerts pages' addresses. */

/** The query a new alert starts from: a widget's, packed. */
export const NEW_ALERT_PARAM = "query";
/** The query has the filters of the page it comes from. */
export const PAGE_FILTERS_PARAM = "pageFilters";

export function alertsHref(projectId: string): string {
  return `/project/${encodeURIComponent(projectId)}/alerts`;
}

export function alertHref(projectId: string, ruleId: string): string {
  return `${alertsHref(projectId)}/${ruleId}`;
}

/** The page of one incident: one fire of a rule, open until its recovery. */
export function incidentHref(projectId: string, incidentId: string): string {
  return `${alertsHref(projectId)}/incidents/${encodeURIComponent(incidentId)}`;
}

/** How much earlier than its window the Traces link starts, at most: an hour. */
const MAX_EARLIER_MS = 60 * 60_000;
/** The rows the Explore table of matching traces shows at most. */
const MATCHING_ROWS = 100;

/**
 * What the matching traces of a rule read of it: its query and condition, and the time the window
 * ends. `kind` is the message's: a recovery keeps every trace, the page and a fire keep the check.
 * `range`: another range than the window before `at`, such as an incident's whole window.
 */
export type AlertTracesRule = Pick<
  AlertNotice,
  "query" | "operator" | "threshold" | "windowMinutes" | "at"
> &
  Partial<Pick<AlertNotice, "kind">> & { range?: DashboardRange };

/**
 * The matching traces of a rule at a time: the Traces page with the rule's filter and its per-trace
 * check (`trace-check.ts`), ending at that time. The alert counts a trace when it is known, after it
 * ends; the page lists it by its start. So the page starts one window earlier (an hour at most),
 * and a slow trace that pushed the value over is on it. A scorer rule opens its results in Explore:
 * the Traces filter has no scorer. Null: the stored query is malformed.
 */
export function alertTracesHref(projectId: string, rule: AlertTracesRule): string | null {
  const check = alertMatchingCheck(rule);
  if (!check || !rule.query) return null;
  if (check.table === "scores") return alertExploreHref(projectId, rule);
  return widgetTracesHref(
    projectId,
    withClause(queryFilter(rule.query), check.clause),
    alertMatchingRange(rule),
  );
}

/**
 * The same matching traces in Explore: a table of RQL rows, each one a trace (or a scorer result)
 * that opens it, over the same range. The text says the rule's filter and its check, so a person
 * can change it there.
 */
export function alertExploreHref(projectId: string, rule: AlertTracesRule): string | null {
  const check = alertMatchingCheck(rule);
  const text = alertMatchingRql(rule);
  if (!check || text === null) return null;
  return explorePanelHref(
    projectId,
    { title: check.said, query: sqlWidgetQuery(text), chart: "table" },
    { filters: {}, range: alertMatchingRange(rule) },
  );
}

/**
 * The RQL text of the matching rows: the check's condition and the rule's filter, newest first, at
 * most 100. It runs over `alertMatchingRange`. Null: the stored query is malformed.
 */
export function alertMatchingRql(rule: AlertTracesRule): string | null {
  const check = alertMatchingCheck(rule);
  if (!check) return null;
  const { scorer: _, ...filter } = rule.query?.form?.filters ?? {};
  const own = [check.scope, check.rql].filter(Boolean).join(" and ");
  const where = [...(own ? [own] : []), ...filterConditions(filter, check.table)];
  const [columns, time] =
    check.table === "scores"
      ? ["trace_id, scorer, value, passed, scored_at", "scored_at"]
      : ["trace_id, started_at, duration_ms, cost_usd", "started_at"];
  return [
    `select ${columns}`,
    `from ${check.table}`,
    ...(where.length > 0 ? [`where ${where.join("\n  and ")}`] : []),
    `order by ${time} desc`,
    `limit ${MATCHING_ROWS}`,
  ].join("\n");
}

/**
 * The check the matching rows keep: the rule's, or none for a recovery, which shows every row the
 * rule reads (a scorer rule's scorer stays). Null: the stored query is malformed.
 */
export function alertMatchingCheck(rule: AlertTracesRule): AlertTraceCheck | null {
  const check = alertTraceCheck(rule);
  return check && rule.kind === "recovery" ? withoutCheck(check) : check;
}

/** The rule's `range`, else one window before the rule's window (an hour at most), to the time. */
export function alertMatchingRange({ windowMinutes, at, range }: AlertTracesRule): DashboardRange {
  if (range) return range;
  return {
    preset: EXACT_RANGE,
    from: tracesSince(windowMinutes, at).toISOString(),
    to: at.toISOString(),
  };
}

/**
 * Where the traces a rule read at a time start: one window before its window, an hour at most.
 * The alert counts a trace when it is known, after it ends; the Traces page lists it by its start.
 */
export function tracesSince(windowMinutes: number, at: Date): Date {
  const windowMs = windowMinutes * 60_000;
  return new Date(at.getTime() - windowMs - Math.min(windowMs, MAX_EARLIER_MS));
}

/** The parameter's value while the query is in the fragment, which no request carries. */
export const IN_FRAGMENT = "hash";
const MAX_QUERY_JSON = MAX_FILTER_BYTES + 1_000;

/** The empty form, or the form with a query, ungrouped. A long query is in the fragment. */
export function newAlertHref(projectId: string, query?: MetricQuery, pageFilters = false): string {
  const path = `${alertsHref(projectId)}/new`;
  if (!query) return path;
  const value = pack({ ...query, dimensions: [], bucket: undefined });
  const params = new URLSearchParams({ [NEW_ALERT_PARAM]: value });
  if (pageFilters) params.set(PAGE_FILTERS_PARAM, "1");
  const href = `${path}?${params}`;
  if (href.length <= MAX_SEARCH_CHARS) return href;
  params.set(NEW_ALERT_PARAM, IN_FRAGMENT);
  return `${path}?${params}#${value}`;
}

/** The query of a link, unchecked: packed, or the JSON of links before it. */
export function alertQueryOf(value: string): unknown {
  if (!value.startsWith("{")) return unpack(value, MAX_QUERY_JSON);
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

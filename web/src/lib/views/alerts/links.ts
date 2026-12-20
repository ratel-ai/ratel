import { MAX_FILTER_BYTES } from "@/lib/contracts/filter-budget";
import { MEASURES, type MetricQuery } from "@/lib/contracts/query";
import { pack, unpack } from "@/lib/synthesis/traces/compact-json";
import { withClause } from "@/lib/synthesis/traces/trace-filter-clauses";
import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";
import type { AlertNotice } from "@/lib/views/alerts/notifier";
import { MAX_SEARCH_CHARS } from "@/lib/views/dashboards/filters";
import { EXACT_RANGE, widgetTracesHref } from "@/lib/views/dashboards/links";
import { queryFilter } from "@/lib/views/dashboards/widget";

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

/** How much earlier than its window the Traces link starts, at most: an hour. */
const MAX_EARLIER_MS = 60 * 60_000;

/** What the Traces link of a message reads of it. */
export type AlertTracesRule = Pick<
  AlertNotice,
  "query" | "operator" | "threshold" | "windowMinutes" | "at" | "kind"
>;

/**
 * The Traces page of a message: the rule's filter, ending at the message. The alert counts a trace
 * when it is known, after it ends; the page lists it by its start. So the page starts one window
 * earlier (an hour at most), and a slow trace that pushed the value over is on it. A fire above
 * keeps the traces that pushed the value over where the filter can say it. Null: no trace filter
 * says the rule (Custom text, a malformed query, or a scorer's results).
 */
export function alertTracesHref(projectId: string, rule: AlertTracesRule): string | null {
  const { query, windowMinutes, at } = rule;
  const measure = query?.form?.measures[0]?.measure;
  if (!query || !measure || MEASURES[measure].byScorer) return null;
  const windowMs = windowMinutes * 60_000;
  const from = new Date(at.getTime() - windowMs - Math.min(windowMs, MAX_EARLIER_MS));
  return widgetTracesHref(projectId, withClause(queryFilter(query), narrowing(rule)), {
    preset: EXACT_RANGE,
    from: from.toISOString(),
    to: at.toISOString(),
  });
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

/** The clause that keeps the traces that pushed a fire above over its threshold, or none. */
function narrowing({ query, operator, threshold, kind }: AlertTracesRule): TraceFilter | undefined {
  const measure = query?.form?.measures[0];
  if (kind !== "fire" || operator !== "above" || !measure) return undefined;
  if (measure.measure === "error_rate") return { status: "failed" };
  if (measure.aggregation !== "avg") return undefined;
  if (measure.measure === "cost") return { minCostUsd: threshold };
  if (measure.measure === "tokens") return { minTokens: threshold };
  return undefined;
}

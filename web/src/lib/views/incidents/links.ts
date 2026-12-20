import { getMetric } from "@/lib/synthesis/metrics/catalog";
import {
  type AlertTracesRule,
  alertExploreHref,
  alertHref,
  alertMatchingCheck,
  alertMatchingRql,
  alertTracesHref,
  incidentHref,
  tracesSince,
} from "@/lib/views/alerts/links";
import { type DashboardRange, dashboardHref, EXACT_RANGE } from "@/lib/views/dashboards/links";
import { formQuery } from "@/lib/views/dashboards/metric-rql";
import { explorePanelHref } from "@/lib/views/explore/links";
import type { AlertIncident } from "@/lib/views/incidents/types";
import { incidentChartRange } from "@/lib/views/incidents/view";

/**
 * The addresses of an incident's page: its rule, its traces, its matching traces, the rule's
 * measure in Explore and its related dashboards, each over the incident's window. Pure and safe
 * for the browser.
 */

/** What the links read of an incident. */
export type IncidentLinked = Pick<
  AlertIncident,
  | "id"
  | "projectId"
  | "ruleId"
  | "ruleName"
  | "query"
  | "operator"
  | "threshold"
  | "windowMinutes"
  | "openedAt"
  | "resolvedAt"
>;

/** Where an incident's page leads. Null: the rule is deleted, or its stored query is malformed. */
export interface IncidentLinks {
  incident: string;
  alert: string | null;
  /** The traces of the incident's window with the rule's filter. */
  traces: string | null;
  /** The same traces in Explore, as a table of RQL rows. */
  tracesExplore: string | null;
  /** The traces of the window that fail the rule's per-trace check (`alerts/trace-check.ts`). */
  matching: string | null;
  matchingExplore: string | null;
  /** The RQL text of the matching rows, which runs over the incident's window. */
  matchingRql: string | null;
  /** What the check keeps, in words. */
  check: string | null;
  /** The rule's measure in Explore over the incident's window. */
  explore: string | null;
}

/**
 * The incident's window: from where the traces of its fire start (`tracesSince`: one window before
 * the rule's window, an hour at most, so a slow trace that fired it is there) to its resolution, or
 * to now while it is open.
 */
export function incidentWindow(
  {
    openedAt,
    resolvedAt,
    windowMinutes,
  }: Pick<AlertIncident, "openedAt" | "resolvedAt" | "windowMinutes">,
  now: Date,
): DashboardRange {
  return {
    preset: EXACT_RANGE,
    from: tracesSince(windowMinutes, openedAt).toISOString(),
    to: (resolvedAt ?? now).toISOString(),
  };
}

/** The links of an incident's page, each over the incident's window. */
export function incidentLinks(incident: IncidentLinked, now: Date): IncidentLinks {
  const { projectId } = incident;
  const range = incidentWindow(incident, now);
  const rule: AlertTracesRule = { ...incident, at: new Date(range.to), range };
  const fire = { ...rule, kind: "fire" as const };
  // A recovery's links keep every trace the rule reads: the traces of the incident.
  const every = { ...rule, kind: "recovery" as const };
  return {
    incident: incidentHref(projectId, incident.id),
    alert: incident.ruleId ? alertHref(projectId, incident.ruleId) : null,
    traces: alertTracesHref(projectId, every),
    tracesExplore: alertExploreHref(projectId, every),
    matching: alertTracesHref(projectId, fire),
    matchingExplore: alertExploreHref(projectId, fire),
    matchingRql: alertMatchingRql(fire),
    check: alertMatchingCheck(fire)?.said ?? null,
    explore: ruleExploreHref(incident, range, now),
  };
}

/** A related dashboard over the incident's window: its range params, as the time picker sets them. */
export function incidentDashboardHref(
  incident: IncidentLinked,
  dashboardId: string,
  now: Date,
): string {
  const { preset, from, to } = incidentWindow(incident, now);
  const params = new URLSearchParams({ range: preset, from, to });
  return `${dashboardHref(incident.projectId, dashboardId)}?${params}`;
}

/**
 * The rule's measure in Explore: a line by the bucket of the page's chart (`incidentChartRange`) of
 * a metric rule; the number of Custom RQL text. Null: the stored query is malformed.
 */
function ruleExploreHref(
  incident: IncidentLinked,
  range: DashboardRange,
  now: Date,
): string | null {
  const { query } = incident;
  if (!query) return null;
  const view = { filters: {}, range };
  if (!query.form)
    return explorePanelHref(
      incident.projectId,
      { title: incident.ruleName, query, chart: "number" },
      view,
    );
  const finest = getMetric(query.form.measures[0].measure)?.buckets.includes("hour")
    ? "hour"
    : "day";
  // By the bucket of the page's chart: by the day past 5 days.
  const { bucket } = incidentChartRange(incident, finest, now);
  const series = { ...query.form, bucket };
  return explorePanelHref(
    incident.projectId,
    { title: incident.ruleName, query: formQuery(series, "line", bucket), chart: "line" },
    view,
  );
}

import type { getDb } from "@/lib/platform/db/client";
import { getMetric } from "@/lib/synthesis/metrics/catalog";
import {
  type MetricResult,
  QueryError,
  runQuery,
  type SqlResult,
} from "@/lib/synthesis/metrics/query";
import { RQL_ONLY } from "@/lib/views/alerts/preview";
import type { DashboardRange } from "@/lib/views/dashboards/links";
import { formQuery } from "@/lib/views/dashboards/metric-rql";
import { formAsMetric } from "@/lib/views/dashboards/sql-chart";
import { sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import {
  type IncidentLinks,
  incidentDashboardHref,
  incidentLinks,
  incidentWindow,
} from "@/lib/views/incidents/links";
import { getIncident, incidentEvents } from "@/lib/views/incidents/store";
import type { AlertIncident, RelatedDashboard } from "@/lib/views/incidents/types";
import {
  type IncidentMoment,
  incidentChartRange,
  incidentTimeline,
} from "@/lib/views/incidents/view";
// Kind sql runs through the seam this module registers.
import "@/lib/synthesis/rql/query";

/**
 * The read model of an incident's page, which `get_incident` returns too: what fired, its
 * timeline, its window, its links and its related dashboards, each opened on its window. The
 * chart and the matching traces read the traces apart, so a page shows its header first.
 */
export interface IncidentPage {
  incident: AlertIncident;
  timeline: IncidentMoment[];
  /** From one rule window before the fire to the resolution, or now. */
  window: DashboardRange;
  links: IncidentLinks;
  related: (RelatedDashboard & { href: string })[];
}

/** The rule's measure around the incident: its points, and the range they cover. */
export interface IncidentChart {
  result: MetricResult;
  since: Date;
  until: Date;
}

type Db = Parameters<typeof getIncident>[2];

/** One incident of the project with all its page shows, or null when the project has none such. */
export async function readIncident(
  projectId: string,
  incidentId: string,
  { db, now = new Date() }: { db?: Db; now?: Date } = {},
): Promise<IncidentPage | null> {
  const found = await getIncident(projectId, incidentId, db, { related: true });
  if (!found) return null;
  const { related = [], ...incident } = found;
  const events = await incidentEvents(incident, db);
  return {
    incident,
    timeline: incidentTimeline(incident, events),
    window: incidentWindow(incident, now),
    links: incidentLinks(incident, now),
    related: related.map((dashboard) => ({
      ...dashboard,
      href: incidentDashboardHref(incident, dashboard.id, now),
    })),
  };
}

/**
 * The rule's measure around the incident (`incidentChartRange`), read through RQL as the text of
 * its selection by bucket, as the alert's preview reads it. Null: a rule of Custom RQL text, a
 * malformed query, or RQL refused the read.
 */
export async function loadIncidentChart(
  incident: Pick<AlertIncident, "projectId" | "query" | "openedAt" | "resolvedAt">,
  now: Date = new Date(),
): Promise<IncidentChart | null> {
  const form = incident.query?.form;
  if (!form) return null;
  const finest = getMetric(form.measures[0].measure)?.buckets.includes("hour") ? "hour" : "day";
  const { since, until, bucket } = incidentChartRange(incident, finest, now);
  const series = { ...form, bucket };
  try {
    const result = await runQuery(
      incident.projectId,
      formQuery(series, "line", bucket),
      { since, until },
      RQL_ONLY,
    );
    return { result: formAsMetric(result, series, "line", { since, until }), since, until };
  } catch (error) {
    if (error instanceof QueryError) return null;
    throw error;
  }
}

/**
 * The matching traces of the incident: the rows of `links.matchingRql` over its window, newest
 * first, at most 100. Null: no check says the rule, or RQL refused the read.
 */
export async function loadIncidentMatches(
  page: Pick<IncidentPage, "incident" | "links" | "window">,
): Promise<SqlResult | null> {
  const text = page.links.matchingRql;
  if (!text) return null;
  const since = new Date(page.window.from);
  const until = new Date(page.window.to);
  try {
    return await runQuery(
      page.incident.projectId,
      sqlWidgetQuery(text),
      { since, until },
      RQL_ONLY,
    );
  } catch (error) {
    if (error instanceof QueryError) return null;
    throw error;
  }
}

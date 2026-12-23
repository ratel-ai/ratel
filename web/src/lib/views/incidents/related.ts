import type { MetricForm, Query } from "@/lib/contracts/query";
import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";
import type { AlertQuery } from "@/lib/views/alerts/types";
import { getDashboards } from "@/lib/views/dashboards/store";
import { isWidget } from "@/lib/views/dashboards/stored-widget";
import type { Dashboard } from "@/lib/views/dashboards/types";
import { queryFilter, queryScorerId } from "@/lib/views/dashboards/widget";
import type { RelatedDashboard } from "@/lib/views/incidents/types";

type Db = Parameters<typeof getDashboards>[2];

/**
 * The dashboards related to an incident, read now: the ones pinned on its rule first, then the
 * ones with a widget on its measure. Oldest dashboard first in each group.
 */
export async function relatedDashboards(
  projectId: string,
  query: AlertQuery | null,
  pinnedIds: readonly string[],
  db?: Db,
): Promise<RelatedDashboard[]> {
  // A rule without a measure (Custom text) has its pins only.
  const all = await getDashboards(projectId, form(query) ? undefined : pinnedIds, db);
  const pinned = new Set(pinnedIds);
  const related = all.flatMap((dashboard): RelatedDashboard[] => {
    const widgetIds = query ? measureWidgetIds(query, dashboard) : [];
    const reason = pinned.has(dashboard.id) ? "pinned" : widgetIds.length > 0 ? "measure" : null;
    return reason ? [{ id: dashboard.id, name: dashboard.name, reason, widgetIds }] : [];
  });
  return [
    ...related.filter(({ reason }) => reason === "pinned"),
    ...related.filter(({ reason }) => reason === "measure"),
  ];
}

/**
 * The widgets of a dashboard on the rule's measure (any aggregation, grouped or not) whose
 * filters, with the dashboard's, are no narrower than the rule's: each clause they set, the rule
 * sets to the same values. So the widget shows every trace the rule counted.
 */
export function measureWidgetIds(rule: AlertQuery, dashboard: Dashboard): string[] {
  const ruleForm = form(rule);
  const measure = ruleForm?.measures[0];
  if (!ruleForm || !measure) return [];
  const ruleFilter = queryFilter(rule);
  const scorer = queryScorerId(rule);
  return dashboard.widgets.flatMap((widget) => {
    if (!isWidget(widget)) return [];
    const widgetForm = form(widget.query);
    if (!widgetForm?.measures.some((m) => m.measure === measure.measure)) return [];
    if (queryScorerId(widget.query) !== scorer) return [];
    const clauses = [queryFilter(widget.query), dashboard.filters as TraceFilter];
    return clauses.every((filter) => isNoNarrower(filter, ruleFilter)) ? [widget.id] : [];
  });
}

/** The selection of a query of kind sql written by the form; none for Custom text. */
function form(query: Query | null): MetricForm | undefined {
  return query?.kind === "sql" ? query.form : undefined;
}

function isNoNarrower(filter: TraceFilter, rule: TraceFilter): boolean {
  return Object.entries(filter).every(
    ([key, value]) =>
      isEmpty(value) || canonical(value) === canonical(rule[key as keyof TraceFilter]),
  );
}

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === "object" && Object.keys(value).length === 0;
}

/** A value with its lists sorted and its keys in order, so the order of values says nothing. */
function canonical(value: unknown): string {
  return JSON.stringify(sorted(value));
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map(sorted).sort((a, b) => (canonical(a) < canonical(b) ? -1 : 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => !isEmpty(v))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, sorted(v)]),
    );
  return value;
}

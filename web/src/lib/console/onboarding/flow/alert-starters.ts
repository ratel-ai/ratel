import {
  type Aggregation,
  type MeasureId,
  metricQuery,
  type SqlQuery,
} from "@/lib/contracts/query";
import type { MetricUnit } from "@/lib/synthesis/metrics/catalog";
import { measuredText, WINDOW_LABELS } from "@/lib/views/alerts/format";
import { ALERT_CHART } from "@/lib/views/alerts/parse-rule";
import type { AlertDraft, AlertWindow } from "@/lib/views/alerts/types";
import { formQuery } from "@/lib/views/dashboards/metric-rql";
import { formOf } from "@/lib/views/dashboards/widget";

/** What the project does now, over the last 7 days; null when it cannot be read or has no data. */
export type AlertBaseline = {
  errorRate: number | null;
  /** A day's share of the week's cost. */
  dailyCost: number | null;
  p95Ms: number | null;
};

export type AlertStarter = {
  id: "errors" | "cost" | "latency";
  name: string;
  /** "Above 9% over 1 hour" */
  detail: string;
  /** What the measure is now, as the alert would read it; null with no number. */
  now: string | null;
  draft: Omit<AlertDraft, "destinationIds">;
};

type Spec = {
  id: AlertStarter["id"];
  name: string;
  measure: MeasureId;
  aggregation: Aggregation;
  unit: MetricUnit;
  windowMinutes: AlertWindow;
  current: keyof AlertBaseline;
  /** The line with no number yet. */
  fallback: number;
  /** The line for what the project does now: about twice it, never under a floor. */
  line(current: number): number;
};

const SPECS: readonly Spec[] = [
  {
    id: "errors",
    name: "Error rate goes up",
    measure: "error_rate",
    aggregation: "rate",
    unit: "ratio",
    windowMinutes: 60,
    current: "errorRate",
    fallback: 0.05,
    line: (rate) => Math.min(0.5, Math.max(0.05, Math.ceil(rate * 200 - 1e-9) / 100)),
  },
  {
    id: "cost",
    name: "Daily cost goes up",
    measure: "cost",
    aggregation: "sum",
    unit: "usd",
    windowMinutes: 1440,
    current: "dailyCost",
    fallback: 10,
    line: (cost) => Math.max(1, roundUp(cost * 2)),
  },
  {
    id: "latency",
    name: "Runs get slow",
    measure: "latency",
    aggregation: "p95",
    unit: "ms",
    windowMinutes: 60,
    current: "p95Ms",
    fallback: 30_000,
    line: (ms) => Math.max(1_000, roundUp(ms * 2)),
  },
];

/** Up to the next number with one significant digit: 74 is 80, 8,600 is 9,000. */
function roundUp(value: number): number {
  if (value <= 0) return 0;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude - 1e-9) * magnitude;
}

function queryOf(spec: Pick<Spec, "measure" | "aggregation">): SqlQuery {
  return formQuery(formOf(metricQuery(spec.measure, spec.aggregation)), ALERT_CHART, "hour");
}

/**
 * The onboarding alert step's ready-made alerts: error rate, a day's cost and slow runs, each at
 * about twice what the project does now, so it speaks when something changes and not before.
 */
export function alertStarters(baseline: AlertBaseline): AlertStarter[] {
  return SPECS.map((spec) => {
    const current = baseline[spec.current];
    const threshold = current === null ? spec.fallback : spec.line(current);
    return {
      id: spec.id,
      name: spec.name,
      detail: `Above ${measuredText(threshold, spec.unit)} over ${WINDOW_LABELS[spec.windowMinutes]}`,
      now: current === null ? null : measuredText(current, spec.unit),
      draft: {
        name: spec.name,
        query: queryOf(spec),
        operator: "above",
        threshold,
        windowMinutes: spec.windowMinutes,
      },
    };
  });
}

const WEEK_MS = 7 * 86_400_000;

export type AlertStarterDeps = {
  /** The query's one number over the window; null with none. */
  measure(
    projectId: string,
    query: SqlQuery,
    window: { since: Date; until: Date },
  ): Promise<number | null>;
};

const defaultDeps: AlertStarterDeps = {
  measure: async (projectId, query, window) => {
    const { measureSqlValue } = await import("@/lib/views/alerts/sql-value");
    const measured = await measureSqlValue(projectId, query, window);
    return "error" in measured ? null : measured.value;
  },
};

/** The starters at the project's last 7 days; a measure that cannot be read keeps its default. */
export async function loadAlertStarters(
  projectId: string,
  deps: AlertStarterDeps = defaultDeps,
  now: Date = new Date(),
): Promise<AlertStarter[]> {
  const window = { since: new Date(now.getTime() - WEEK_MS), until: now };
  const read = (spec: Spec) => deps.measure(projectId, queryOf(spec), window).catch(() => null);
  const [errorRate, weekCost, p95Ms] = await Promise.all(SPECS.map(read));
  return alertStarters({
    errorRate,
    dailyCost: weekCost === null ? null : weekCost / 7,
    p95Ms,
  });
}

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

export type SuggestedAlertId = "errors" | "latency";

/** What the project does over its last week; null without a base, or when it cannot be read. */
export type AlertBaseline = Record<SuggestedAlertId, number | null>;

export type SuggestedAlert = {
  id: SuggestedAlertId;
  name: string;
  /** "Above 9% over 1 hour" */
  detail: string;
  draft: Omit<AlertDraft, "destinationIds">;
};

export type Spec = {
  id: SuggestedAlertId;
  name: string;
  measure: MeasureId;
  aggregation: Aggregation;
  unit: MetricUnit;
  windowMinutes: AlertWindow;
  /** The line without a base. */
  fallback: number;
  /** The line for what the project does now: about twice it, never under a floor. */
  line(current: number): number;
};

export const SPECS: readonly Spec[] = [
  {
    id: "errors",
    name: "Runs fail",
    measure: "error_rate",
    aggregation: "rate",
    unit: "ratio",
    windowMinutes: 60,
    fallback: 0.05,
    line: (rate) => Math.min(0.5, Math.max(0.05, Math.ceil(rate * 200 - 1e-9) / 100)),
  },
  {
    id: "latency",
    name: "Runs get slow",
    measure: "latency",
    aggregation: "p95",
    unit: "ms",
    windowMinutes: 60,
    fallback: 30_000,
    line: (ms) => Math.max(1_000, roundUp(ms * 2)),
  },
];

/**
 * The alerts of the setup's watch card: runs that fail and runs that get slow, for every project.
 * With a base (`project-base.ts`) each one speaks at about twice what the project does now, so it
 * tells when something changes and not before; without one it starts at a usual line.
 */
export function suggestedAlerts(baseline: AlertBaseline): SuggestedAlert[] {
  return SPECS.map((spec) => {
    const { id, name, windowMinutes, unit } = spec;
    const current = baseline[id];
    const threshold = current === null ? spec.fallback : spec.line(current);
    return {
      id,
      name,
      detail: `Above ${measuredText(threshold, unit)} over ${WINDOW_LABELS[windowMinutes]}`,
      draft: { name, query: queryOf(spec), operator: "above", threshold, windowMinutes },
    };
  });
}

export function queryOf(spec: Pick<Spec, "measure" | "aggregation">): SqlQuery {
  return formQuery(formOf(metricQuery(spec.measure, spec.aggregation)), ALERT_CHART, "hour");
}

/** Up to the next number with one significant digit: 74 is 80, 8,600 is 9,000. */
function roundUp(value: number): number {
  if (value <= 0) return 0;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude - 1e-9) * magnitude;
}

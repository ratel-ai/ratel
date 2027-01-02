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

/** What the project does over its last week; null without a base, or when it cannot be read. */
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
  /** What the measure is now, as the alert would read it. */
  now: string;
  draft: Omit<AlertDraft, "destinationIds">;
};

export type Spec = {
  id: AlertStarter["id"];
  name: string;
  measure: MeasureId;
  aggregation: Aggregation;
  unit: MetricUnit;
  windowMinutes: AlertWindow;
  current: keyof AlertBaseline;
  /** Where the form starts. */
  fallback: number;
  /** The line for what the project does now: about twice it, never under a floor. */
  line(current: number): number;
};

export const SPECS: readonly Spec[] = [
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
export function roundUp(value: number): number {
  if (value <= 0) return 0;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude - 1e-9) * magnitude;
}

export function queryOf(spec: Pick<Spec, "measure" | "aggregation">): SqlQuery {
  return formQuery(formOf(metricQuery(spec.measure, spec.aggregation)), ALERT_CHART, "hour");
}

/**
 * The onboarding alert step's ready-made alerts: error rate, a day's cost and slow runs, each at
 * about twice what the project does now, so it speaks when something changes and not before. Only
 * the measures with a number (a base, `project-base.ts`) get one.
 */
export function alertStarters(baseline: AlertBaseline): AlertStarter[] {
  return SPECS.flatMap((spec) => {
    const current = baseline[spec.current];
    if (current === null) return [];
    const threshold = spec.line(current);
    return [
      {
        id: spec.id,
        name: spec.name,
        detail: `Above ${measuredText(threshold, spec.unit)} over ${WINDOW_LABELS[spec.windowMinutes]}`,
        now: measuredText(current, spec.unit),
        draft: draftOf(spec, spec.name, threshold, spec.windowMinutes),
      },
    ];
  });
}

/**
 * The alerts of the setup's watch card: runs that fail and runs that get slow, for every project.
 * Without a base each one starts at the form's usual line.
 */
export function suggestedAlerts(
  baseline: AlertBaseline,
): Pick<AlertStarter, "id" | "name" | "detail" | "draft">[] {
  return SUGGESTED.flatMap(({ id, name }) => {
    const spec = SPECS.find((known) => known.id === id);
    if (!spec) return [];
    const current = baseline[spec.current];
    const threshold = current === null ? spec.fallback : spec.line(current);
    return [
      {
        id,
        name,
        detail: `Above ${measuredText(threshold, spec.unit)} over ${WINDOW_LABELS[spec.windowMinutes]}`,
        draft: draftOf(spec, name, threshold, spec.windowMinutes),
      },
    ];
  });
}

const SUGGESTED = [
  { id: "errors", name: "Runs fail" },
  { id: "latency", name: "Runs get slow" },
] as const;

function draftOf(
  spec: Spec,
  name: string,
  threshold: number,
  windowMinutes: AlertWindow,
): Omit<AlertDraft, "destinationIds"> {
  return { name, query: queryOf(spec), operator: "above", threshold, windowMinutes };
}

/**
 * Where the step's own alert starts: the error-rate starter's query, above 5% over 1 hour. The
 * person changes it with the alerts page's own fields.
 */
export const OWN_ALERT_START = {
  query: queryOf(SPECS[0]),
  operator: "above",
  threshold: SPECS[0].fallback,
  windowMinutes: SPECS[0].windowMinutes,
} as const satisfies Omit<AlertDraft, "destinationIds" | "name">;

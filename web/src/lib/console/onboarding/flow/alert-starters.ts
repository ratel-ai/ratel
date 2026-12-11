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

function draftOf(
  spec: Spec,
  name: string,
  threshold: number,
  windowMinutes: AlertWindow,
): Omit<AlertDraft, "destinationIds"> {
  return { name, query: queryOf(spec), operator: "above", threshold, windowMinutes };
}

/** The windows the step's own form offers. */
export const ALERT_FORM_WINDOWS = [60, 1440] as const satisfies readonly AlertWindow[];
export type AlertFormWindow = (typeof ALERT_FORM_WINDOWS)[number];

export type AlertMetric = {
  id: AlertStarter["id"];
  label: string;
  /** What the threshold is typed in: a percentage, dollars or seconds. */
  inputUnit: "%" | "$" | "s";
  /** Where the form starts, in the stored unit. */
  threshold: number;
  windowMinutes: AlertFormWindow;
  /** What the measure is now; null without a base. */
  now: string | null;
};

const INPUT: Record<
  AlertStarter["id"],
  { label: string; inputUnit: AlertMetric["inputUnit"]; scale: number }
> = {
  errors: { label: "Error rate", inputUnit: "%", scale: 100 },
  cost: { label: "Cost", inputUnit: "$", scale: 1 },
  latency: { label: "Latency", inputUnit: "s", scale: 1 / 1000 },
};

/** The form's measures, each at its starting line, with what it is now where there is a base. */
export function alertMetrics(baseline: AlertBaseline): AlertMetric[] {
  return SPECS.map((spec) => {
    const current = baseline[spec.current];
    return {
      id: spec.id,
      label: INPUT[spec.id].label,
      inputUnit: INPUT[spec.id].inputUnit,
      threshold: spec.fallback,
      windowMinutes: spec.windowMinutes === 1440 ? 1440 : 60,
      now: current === null ? null : measuredText(current, spec.unit),
    };
  });
}

/** A typed threshold in the stored unit; null when it is not a number of 0 or more. */
export function thresholdOfInput(metric: AlertStarter["id"], text: string): number | null {
  if (text.trim() === "") return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return null;
  return Number((value / INPUT[metric].scale).toFixed(6));
}

export function inputOfThreshold(metric: AlertStarter["id"], threshold: number): string {
  return String(Number((threshold * INPUT[metric].scale).toFixed(6)));
}

/** The form's alert: the same draft a starter makes, named after its measure and line. */
export function customAlertDraft({
  metric,
  threshold,
  windowMinutes,
}: {
  metric: AlertStarter["id"];
  threshold: number;
  windowMinutes: AlertWindow;
}): Omit<AlertDraft, "destinationIds"> {
  const spec = SPECS.find((item) => item.id === metric) ?? SPECS[0];
  const name = `${INPUT[spec.id].label} above ${measuredText(threshold, spec.unit)}`;
  return draftOf(spec, name, threshold, windowMinutes);
}

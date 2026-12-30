import { type ComparedCase, isShared } from "./compare";
import type { Trial } from "./experiment";

/**
 * What one run of the agent costs and how long it takes, from the trials of an eval run, and the
 * difference between two eval runs. The one place that makes these figures. The cost is what the
 * agent reports: the cost of the judges is not in it. They never change the verdict.
 */
export type FigureTrial = Pick<Trial, "caseVersionId" | "costUsd" | "durationMs">;

export type RunFigures = {
  trials: number;
  /** The trials whose cost is not known: they are not in the mean, and never count as 0. */
  noCost: number;
  /** Null when no trial has a cost. */
  meanCostUsd: number | null;
  /** Of the trials that have a time. Null when none has one. */
  medianMs: number | null;
};

/** The differences are relative to the baseline: 0.41 is 41% more. Null when there is none. */
export type FigureComparison = {
  baseline: RunFigures;
  candidate: RunFigures;
  /** Null also when a trial of either side has no cost: the two means are then not of the same runs. */
  costChange: number | null;
  timeChange: number | null;
};

export function runFigures(trials: readonly FigureTrial[]): RunFigures {
  const costs = trials.flatMap(({ costUsd }) => (costUsd === null ? [] : [costUsd]));
  const times = trials.flatMap(({ durationMs }) => (durationMs === null ? [] : [durationMs]));
  return {
    trials: trials.length,
    noCost: trials.length - costs.length,
    meanCostUsd:
      costs.length === 0 ? null : costs.reduce((sum, usd) => sum + usd, 0) / costs.length,
    medianMs: median(times),
  };
}

/** The figures of the cases that the verdict compares (`compare`): in both runs, with the same scorers. */
export function compareFigures(
  baseline: readonly FigureTrial[],
  candidate: readonly FigureTrial[],
  cases: readonly ComparedCase[],
): FigureComparison {
  const shared = cases.filter(isShared);
  const side = (trials: readonly FigureTrial[], pick: "baseline" | "candidate") => {
    const versions = new Set(shared.map((one) => one[pick]?.versionId));
    return runFigures(trials.filter(({ caseVersionId }) => versions.has(caseVersionId)));
  };
  const before = side(baseline, "baseline");
  const after = side(candidate, "candidate");
  const costsKnown = before.noCost === 0 && after.noCost === 0;
  return {
    baseline: before,
    candidate: after,
    costChange: costsKnown ? changeOf(before.meanCostUsd, after.meanCostUsd) : null,
    timeChange: changeOf(before.medianMs, after.medianMs),
  };
}

/** `$0.032 → $0.045 (+41%)`, or why there is no difference. */
export function costText({ baseline, candidate, costChange }: FigureComparison): string {
  if (baseline.meanCostUsd === null && candidate.meanCostUsd === null) {
    const ran = baseline.medianMs !== null || candidate.medianMs !== null;
    return ran ? "the agent reports none" : NO_FIGURE;
  }
  const side = ({ meanCostUsd }: RunFigures) => (meanCostUsd === null ? "none" : usd(meanCostUsd));
  const unknown = [
    { figures: baseline, when: "before" },
    { figures: candidate, when: "after" },
  ].flatMap(({ figures: { noCost, trials }, when }) =>
    noCost > 0 ? [`${noCost} of ${trials} runs ${when}`] : [],
  );
  const note = unknown.length > 0 ? ` (no cost: ${unknown.join(", ")})` : percent(costChange);
  return `${side(baseline)} → ${side(candidate)}${note}`;
}

/** `4.2 s → 3.9 s (−7%)`. */
export function timeText({ baseline, candidate, timeChange }: FigureComparison): string {
  if (baseline.medianMs === null && candidate.medianMs === null) return NO_FIGURE;
  const side = ({ medianMs }: RunFigures) => (medianMs === null ? NO_FIGURE : duration(medianMs));
  return `${side(baseline)} → ${side(candidate)}${percent(timeChange)}`;
}

const NO_FIGURE = "—";

function changeOf(before: number | null, after: number | null): number | null {
  return before === null || after === null || before <= 0 ? null : after / before - 1;
}

function percent(change: number | null): string {
  if (change === null) return "";
  const whole = Math.round(change * 100);
  const sign = whole > 0 ? "+" : whole < 0 ? "−" : "";
  return ` (${sign}${Math.abs(whole).toLocaleString("en-US")}%)`;
}

/** Two significant digits below $1: one model call can cost $0.0002. */
function usd(value: number): string {
  if (value === 0) return "$0";
  const rounded = Number(value.toPrecision(2));
  const digits = rounded >= 1 ? 2 : 1 - Math.floor(Math.log10(rounded));
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

function duration(ms: number): string {
  if (Math.round(ms) < 1_000) return `${Math.round(ms)} ms`;
  if (Math.round(ms / 100) < 600) return `${(ms / 1_000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1_000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

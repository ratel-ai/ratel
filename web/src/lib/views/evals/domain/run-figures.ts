import { type ComparedCase, type CompareRefusal, type Comparison, isShared } from "./compare";
import type { Experiment, Trial, Variant } from "./experiment";

/**
 * What one run of the agent costs and how long it takes, from the trials of an eval run, and the
 * difference between two eval runs. The one place that makes these figures. The cost is what the
 * agent reports: the cost of the judges is not in it. They never change the verdict.
 */
export type FigureTrial = Pick<
  Trial,
  "caseVersionId" | "costUsd" | "durationMs" | "result" | "reason"
>;

export type RunFigures = {
  /** The trials that ended. */
  trials: number;
  /** The trials whose cost is not known: they are not in the mean, and never count as 0. */
  noCost: number;
  /**
   * The trials with no time of a full run: the agent did not start, timed out or ended with an
   * error. They are not in the median: an agent that breaks at once is not a fast one.
   */
  noTime: number;
  /** Each cost is null when no trial has one, and each time when no trial has one. */
  totalCostUsd: number | null;
  meanCostUsd: number | null;
  medianMs: number | null;
  slowestMs: number | null;
};

/** The figures of a run of one eval, and of each variant of its matrix (none with no matrix). */
export type FiguresByVariant = {
  /**
   * With more than one variant, `meanCostUsd` and `medianMs` are null: a mean over two models says
   * nothing. The total, the slowest time and the counts are of all the trials.
   */
  run: RunFigures;
  variants: Array<{ index: number; figures: RunFigures }>;
};

/** A run as the figures read it. */
export type FiguredRun = {
  experiment: Pick<Experiment, "evalId" | "variants" | "params">;
  trials: ReadonlyArray<FigureTrial & Pick<Trial, "variant">>;
};

/** The differences are relative to the baseline: 0.41 is 41% more. Null when there is none. */
export type FigureComparison = {
  baseline: RunFigures;
  candidate: RunFigures;
  /** Null also when a trial of either side has no cost: the two means are then not of the same runs. */
  costChange: number | null;
  /** Null also when a trial of either side has no time, for the same reason. */
  timeChange: number | null;
};

/** Why there is no comparison of the cost and the time. */
export type NoComparison = {
  reason:
    | "variants"
    | "baseline_variants"
    | "no_such_variant"
    | "other_eval"
    | "suite_run"
    | CompareRefusal["reason"];
  message: string;
};

/** One change against the baseline, with the params that each side gave to its agent. */
export type FigureChange = {
  /** The params of the run, over the ones of its eval, with the ones of the variant. */
  params: Record<string, unknown>;
  /** Null when the baseline has no trials to compare with. */
  baselineParams: Record<string, unknown> | null;
} & ({ comparison: FigureComparison; missing: null } | { comparison: null; missing: NoComparison });

/** The changes between two runs, for the run and for each variant of its matrix. */
export type FigureDifferences = {
  run: FigureChange;
  variants: Array<{ index: number } & FigureChange>;
};

/** Of the trials that ended: a run that goes on has figures so far. */
export function runFigures(all: readonly FigureTrial[]): RunFigures {
  const trials = all.filter(({ result }) => result !== null);
  const costs = trials.flatMap(({ costUsd }) => (costUsd === null ? [] : [costUsd]));
  const times = trials.flatMap((trial) =>
    trial.durationMs && !agentBroke(trial) ? [trial.durationMs] : [],
  );
  const total = costs.length === 0 ? null : costs.reduce((sum, usd) => sum + usd, 0);
  return {
    trials: trials.length,
    noCost: trials.length - costs.length,
    noTime: trials.length - times.length,
    totalCostUsd: total === null ? null : exact(total),
    meanCostUsd: total === null ? null : exact(total / costs.length),
    medianMs: median(times),
    slowestMs: times.length === 0 ? null : times.reduce((slowest, ms) => Math.max(slowest, ms)),
  };
}

export function figuresByVariant({
  experiment,
  trials,
}: Omit<FiguredRun, "experiment"> & {
  experiment: Pick<Experiment, "variants">;
}): FiguresByVariant {
  const { variants } = experiment;
  const run = runFigures(trials);
  return {
    run: variants.length > 1 ? { ...run, meanCostUsd: null, medianMs: null } : run,
    variants: variants.map(({ index }) => ({
      index,
      figures: runFigures(trials.filter(({ variant }) => variant === index)),
    })),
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
  const known = (missing: "noCost" | "noTime") => before[missing] === 0 && after[missing] === 0;
  return {
    baseline: before,
    candidate: after,
    costChange: known("noCost") ? changeOf(before.meanCostUsd, after.meanCostUsd) : null,
    timeChange: known("noTime") ? changeOf(before.medianMs, after.medianMs) : null,
  };
}

/**
 * The figures of `compareFigures` for two runs of one eval. A variant reads the variant of the
 * baseline with the same params, else the baseline run when it has no matrix. Two evals, and the
 * evals of a suite run, can run different agents: there is no comparison then.
 */
export function figureDifferences(
  baseline: FiguredRun,
  candidate: FiguredRun,
  compared: Pick<Comparison, "ok" | "cases"> | CompareRefusal,
): FigureDifferences {
  const { variants } = candidate.experiment;
  const [only] = variants.length === 1 ? variants : [];
  const params = paramsOf(candidate, only);
  const none = (missing: NoComparison) => ({
    params,
    baselineParams: null,
    comparison: null,
    missing,
  });
  if (!compared.ok) {
    const { reason, message } = compared;
    return { run: none({ reason, message }), variants: [] };
  }
  const refused = wholeRefusal(baseline, candidate);
  if (refused) return { run: none(refused), variants: [] };

  const before = baseline.experiment.variants;
  const of = ({ trials }: FiguredRun, index: number) =>
    trials.filter(({ variant }) => variant === index);
  const change = (from: Variant | undefined, before: FiguredRun["trials"], to?: Variant) => ({
    params: paramsOf(candidate, to),
    baselineParams: paramsOf(baseline, from),
    comparison: compareFigures(
      before,
      to ? of(candidate, to.index) : candidate.trials,
      compared.cases,
    ),
    missing: null,
  });
  const run =
    variants.length > 1
      ? none(MISSING.variants)
      : before.length > 1
        ? none(MISSING.baseline_variants)
        : change(before[0], baseline.trials, only);
  return {
    run,
    variants: variants.map((variant) => {
      const same = before.find((one) => paramsKey(one.params) === paramsKey(variant.params));
      if (same) return { index: variant.index, ...change(same, of(baseline, same.index), variant) };
      if (before.length === 0) {
        return { index: variant.index, ...change(undefined, baseline.trials, variant) };
      }
      return {
        index: variant.index,
        ...none(MISSING.no_such_variant),
        params: paramsOf(candidate, variant),
      };
    }),
  };
}

const MISSING = {
  variants: {
    reason: "variants",
    message: "This run has more than one variant. Read the change of each variant.",
  },
  baseline_variants: {
    reason: "baseline_variants",
    message:
      "The earlier run has more than one variant, so there is no one cost and time to compare with.",
  },
  no_such_variant: {
    reason: "no_such_variant",
    message: "The earlier run has no variant with these params.",
  },
  other_eval: {
    reason: "other_eval",
    message: "The two runs are of two evals, which can run different agents.",
  },
  suite_run: {
    reason: "suite_run",
    message: "A suite run holds many evals, which can run different agents.",
  },
} as const satisfies Record<string, NoComparison>;

function wholeRefusal(baseline: FiguredRun, candidate: FiguredRun): NoComparison | null {
  const [before, after] = [baseline.experiment.evalId, candidate.experiment.evalId];
  if (before === null || after === null) return MISSING.suite_run;
  return before === after ? null : MISSING.other_eval;
}

function paramsOf({ experiment }: FiguredRun, variant?: Variant): Record<string, unknown> {
  return { ...experiment.params, ...variant?.params };
}

/** One figure as text: `$0.046`, and `no cost: 1 of 8 runs` when a run has none. */
export type FigureText = { value: string; note: string | null };

/** The figures of a run as text. */
export type FigureTexts = Record<
  "meanCost" | "totalCost" | "medianTime" | "slowestTime",
  FigureText
>;

export function figureTexts(figures: RunFigures): FigureTexts {
  return {
    meanCost: oneCost(figures, figures.meanCostUsd),
    totalCost: oneCost(figures, figures.totalCostUsd),
    medianTime: oneTime(figures, figures.medianMs),
    slowestTime: oneTime(figures, figures.slowestMs),
  };
}

/** `$0.032 → $0.045 (+41%)`, or why there is no difference. */
export function costText(figures: FigureComparison): string {
  const { baseline, candidate, costChange } = figures;
  if (baseline.meanCostUsd === null && candidate.meanCostUsd === null) {
    return ran(baseline) || ran(candidate) ? NO_COST : NO_FIGURE;
  }
  const side = ({ meanCostUsd }: RunFigures) => (meanCostUsd === null ? "none" : usd(meanCostUsd));
  const note = missingNote("noCost", sides(figures)) ?? percent(costChange);
  return `${side(baseline)} → ${side(candidate)}${note ? ` (${note})` : ""}`;
}

/** `4.2 s → 3.9 s (−7%)`, or why there is no difference. */
export function timeText(figures: FigureComparison): string {
  const { baseline, candidate, timeChange } = figures;
  if (baseline.medianMs === null && candidate.medianMs === null) return NO_FIGURE;
  const side = ({ medianMs }: RunFigures) => (medianMs === null ? NO_FIGURE : duration(medianMs));
  const note = missingNote("noTime", sides(figures)) ?? percent(timeChange);
  return `${side(baseline)} → ${side(candidate)}${note ? ` (${note})` : ""}`;
}

function oneCost(figures: RunFigures, value: number | null): FigureText {
  // A matrix has a total and no mean: its agent did report a cost.
  if (value === null) {
    const silent = figures.totalCostUsd === null && ran(figures);
    return { value: silent ? NO_COST : NO_FIGURE, note: null };
  }
  return { value: usd(value), note: missingNote("noCost", [{ figures }]) };
}

function oneTime(figures: RunFigures, value: number | null): FigureText {
  if (value === null) return { value: NO_FIGURE, note: null };
  return { value: duration(value), note: missingNote("noTime", [{ figures }]) };
}

type Side = { figures: RunFigures; when?: "before" | "after" };

function sides({ baseline, candidate }: FigureComparison): Side[] {
  return [
    { figures: baseline, when: "before" },
    { figures: candidate, when: "after" },
  ];
}

/** `no cost: 2 of 8 trials after`; null when each trial has the figure. */
function missingNote(missing: "noCost" | "noTime", of: readonly Side[]): string | null {
  const words = of.flatMap(({ figures, when }) =>
    figures[missing] > 0
      ? [`${figures[missing]} of ${figures.trials} trials${when ? ` ${when}` : ""}`]
      : [],
  );
  if (words.length === 0) return null;
  return `${missing === "noCost" ? "no cost" : "no time"}: ${words.join(", ")}`;
}

const NO_FIGURE = "—";
const NO_COST = "no cost reported";

/** Whether an agent ran to its end: only then is a missing cost one that it did not report. */
function ran({ trials, noTime }: RunFigures): boolean {
  return noTime < trials;
}

/** The order of the keys does not matter. */
function paramsKey(params: Record<string, unknown>): string {
  return JSON.stringify(Object.entries(params).sort(([left], [right]) => (left < right ? -1 : 1)));
}

/** `scoreRun` gives a `fail` a reason only when the agent ended with an error, and no scorer read it. */
function agentBroke({ result, reason }: FigureTrial): boolean {
  return result === "fail" && reason !== null;
}

function changeOf(before: number | null, after: number | null): number | null {
  return before === null || after === null || before <= 0 ? null : after / before - 1;
}

function percent(change: number | null): string | null {
  if (change === null) return null;
  const whole = Math.round(change * 100);
  const sign = whole > 0 ? "+" : whole < 0 ? "−" : "";
  return `${sign}${Math.abs(whole).toLocaleString("en-US")}%`;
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

/** Without the noise of a sum of floats: 0.0024, not 0.0023999999999999996. */
function exact(value: number): number {
  return Number(value.toPrecision(12));
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

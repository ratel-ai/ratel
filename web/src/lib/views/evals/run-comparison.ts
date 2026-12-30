import type { Compared } from "./baseline";
import {
  type CaseChange,
  type CaseSide,
  type CaseStatus,
  type ComparedCase,
  type Comparison,
  changedCases,
  compare,
  type Verdict,
} from "./domain/compare";
import { costText, type FigureChange, figureDifferences, timeText } from "./domain/run-figures";
import { paramsText } from "./eval-page";
import { runHref } from "./paths";

/**
 * One run of an eval against another run of the same eval (`?against=<run>` on the run page, the
 * link of a pull request comment): the verdict, the passing cases on each side and the cases that
 * changed. Names and statuses only: no input and no output. Plain data.
 */

export type SideCount = { pass: number; cases: number };
export type ChangedCase = {
  name: string;
  change: CaseChange;
  /** Null for a case that is not in that run. */
  before: CaseStatus | null;
  after: CaseStatus | null;
};

/** The cost and the time of one run of the agent before and after, as the pull request comment says them. */
export type ComparedFigures = {
  /** The index of the variant. Null for the run as a whole. */
  variant: number | null;
  /** The params of the variant, and the ones that differ from the run before. Null: no such params. */
  label: string | null;
} & (
  | { cost: string; time: string }
  /** Why there are none. */
  | { missing: string }
);

export type RunComparisonModel = { beforeRunId: string; beforeHref: string } & (
  | {
      ok: true;
      verdict: Verdict;
      rule: string;
      before: SideCount;
      after: SideCount;
      changed: ChangedCase[];
      excludedMessage: string | null;
      /** One entry, or one for each variant of a matrix. */
      figures: ComparedFigures[];
    }
  /** The two runs do not compare, and why (the run has not ended, or the scorers differ). */
  | { ok: false; message: string }
);

/** Null when `before` is the run itself, a run of another eval, or a run that has not ended. */
export function runComparison(
  projectId: string,
  evalId: string,
  before: Compared,
  after: Compared,
): RunComparisonModel | null {
  const { experiment } = before;
  if (experiment.id === after.experiment.id) return null;
  if (experiment.state !== "completed" || !runOfEval(experiment, evalId)) return null;
  const link = {
    beforeRunId: experiment.id,
    beforeHref: runHref(projectId, evalId, experiment.id),
  };
  const comparison = compare(before, after);
  if (!comparison.ok) return { ...link, ok: false, message: comparison.message };
  return {
    ...link,
    ok: true,
    verdict: comparison.verdict,
    rule: comparison.rule,
    before: sideCount(comparison.cases, ({ baseline }) => baseline),
    after: sideCount(comparison.cases, ({ candidate }) => candidate),
    changed: changedCases(comparison).map(({ name, change, baseline, candidate }) => ({
      name,
      change,
      before: baseline?.status ?? null,
      after: candidate?.status ?? null,
    })),
    excludedMessage: comparison.excludedMessage,
    figures: figuresOf(before, after, comparison),
  };
}

function figuresOf(before: Compared, after: Compared, comparison: Comparison): ComparedFigures[] {
  const { run, variants } = figureDifferences(before, after, comparison);
  if (variants.length > 1) {
    return variants.map((one) => comparedFigures(one, one.index, paramsAt(after, one.index)));
  }
  return [comparedFigures(run, null, after.experiment.variants[0]?.params ?? {})];
}

function comparedFigures(
  change: FigureChange,
  variant: number | null,
  own: Record<string, unknown>,
): ComparedFigures {
  const at = { variant, label: changeLabel(change, own) };
  return change.comparison
    ? { ...at, cost: costText(change.comparison), time: timeText(change.comparison) }
    : { ...at, missing: change.missing.message };
}

const paramsAt = ({ experiment }: Compared, index: number) =>
  experiment.variants.find((one) => one.index === index)?.params ?? {};

/** `model=small → model=large`: the params of the variant (`own`) and the ones that differ. */
function changeLabel(
  { params, baselineParams }: FigureChange,
  own: Record<string, unknown>,
): string | null {
  const before = baselineParams ?? params;
  const names = [...new Set([...Object.keys(before), ...Object.keys(params)])].filter(
    (name) => name in own || JSON.stringify(before[name]) !== JSON.stringify(params[name]),
  );
  if (names.length === 0) return null;
  const text = (of: Record<string, unknown>) =>
    paramsText(Object.fromEntries(names.flatMap((name) => (name in of ? [[name, of[name]]] : []))));
  return [...new Set([text(before), text(params)])].join(" → ");
}

/** Whether a run belongs to the eval. A suite run from before holds many evals. */
export function runOfEval(experiment: Compared["experiment"], evalId: string): boolean {
  return (
    experiment.evalId === evalId ||
    (experiment.evalId === null && experiment.evalVersions.some((one) => one.evalId === evalId))
  );
}

function sideCount(
  cases: readonly ComparedCase[],
  side: (one: ComparedCase) => CaseSide | null,
): SideCount {
  const sides = cases.flatMap((one) => side(one) ?? []);
  return { pass: sides.filter(({ status }) => status === "pass").length, cases: sides.length };
}

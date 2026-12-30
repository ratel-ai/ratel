import type { Compared } from "./baseline";
import {
  type CaseChange,
  type CaseSide,
  type CaseStatus,
  type ComparedCase,
  changedCases,
  compare,
  type Verdict,
} from "./domain/compare";
import { costText, type FigureComparison, figureDifferences, timeText } from "./domain/run-figures";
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

/**
 * The cost and the time of one run of the agent before and after, as the pull request comment says
 * them. `label` has the params of a variant, and is null for the run as a whole.
 */
export type ComparedFigures = { label: string | null } & (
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
    figures: figuresOf(before, after, comparison.cases),
  };
}

function figuresOf(
  before: Compared,
  after: Compared,
  cases: readonly ComparedCase[],
): ComparedFigures[] {
  const text = (figures: FigureComparison) => ({
    cost: costText(figures),
    time: timeText(figures),
  });
  const found = figureDifferences(before, after, cases);
  if (!found) return [];
  const { variants } = after.experiment;
  const labelOf = (index: number) =>
    paramsText(variants.find((one) => one.index === index)?.params ?? {});
  if (found.run) {
    // At most one variant on each side. With other params before, the label has both.
    const labels = [before.experiment.variants[0], variants[0]].flatMap((one) =>
      one ? [paramsText(one.params)] : [],
    );
    return [{ label: [...new Set(labels)].join(" → ") || null, ...text(found.run) }];
  }
  if (found.variants.length === 0) return [{ label: null, missing: BEFORE_IS_MATRIX }];
  return found.variants.map(({ index, comparison }) => ({
    label: labelOf(index),
    ...(comparison ? text(comparison) : { missing: NOT_BEFORE }),
  }));
}

const BEFORE_IS_MATRIX =
  "The earlier run has more than one variant, so there is no one cost and time to compare with.";
const NOT_BEFORE = "The earlier run has no variant with these params.";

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

import type { Compared } from "./baseline";
import { compare } from "./domain/compare";
import {
  type Counts,
  countTrials,
  type Experiment,
  type FrozenCase,
  type Trial,
} from "./domain/experiment";
import { figureDifferences, figuresByVariant } from "./domain/run-figures";
import { runDelta, runScore } from "./domain/suite";
import type { SuiteTable } from "./suite-view";

/** One case of an experiment with its raw counts. */
export type CaseCounts = FrozenCase & { counts: Counts };

/**
 * The wire shape (`protocol/evals/v1/experiment.schema.json`). It has no captured text: no output,
 * no tool call and no scorer reason. The experiment page shows those to a member. A scorer has
 * `notSeen` when its judge did not see all: the sentence has only counts. With the suite, it also
 * has each eval with its score and its delta against the baseline, and the verdict.
 */
export function experimentView(
  experiment: Experiment,
  trials: readonly Trial[],
  url: string,
  suite: SuiteTable | null = null,
  baseline: Compared | null = null,
) {
  const byCase = trialsByCase(trials);
  return {
    v: 1 as const,
    experimentId: experiment.id,
    state: experiment.state,
    url,
    sandboxVersionId: experiment.sandboxVersionId,
    git: { commit: experiment.gitCommit, dirty: experiment.gitDirty },
    params: experiment.params,
    trialsPerCase: experiment.trialsPerCase,
    counts: countTrials(trials),
    cases: caseCounts(experiment, trials).map(({ counts, ...frozen }) => ({
      caseId: frozen.caseId,
      caseVersionId: frozen.versionId,
      number: frozen.number,
      name: frozen.name,
      counts,
      trials: (byCase.get(frozen.versionId) ?? []).map((trial) => ({
        trialId: trial.id,
        index: trial.index,
        result: trial.result,
        reason: trial.result === "invalid" ? trial.reason : null,
        traceId: trial.traceId,
        sandboxRunId: trial.sandboxRunId,
        scorers: trial.scorers.map(({ name, gating, status, notSeen }) => ({
          name,
          gating,
          status,
          ...(notSeen ? { notSeen } : {}),
        })),
      })),
    })),
    ...(suite ? suiteFields(suite) : {}),
    ...runFields(experiment, trials, baseline),
    createdAt: experiment.createdAt.toISOString(),
    finishedAt: experiment.finishedAt?.toISOString() ?? null,
  };
}

/**
 * The fields of a run of one eval (decision `runs-per-eval`): its eval, its dataset, its variants,
 * its score with the rule, the cost and the time of one run of the agent, and its deltas against the
 * baseline of its eval. Null for a suite run. `figuresDelta` is also null until the run ends, and
 * when the two runs do not compare.
 */
export function runFields(
  experiment: Experiment,
  trials: readonly Trial[],
  baseline: Compared | null,
) {
  const { evalId, datasetId, variants } = experiment;
  if (evalId === null) {
    return {
      evalId,
      datasetId,
      variants,
      run: null,
      runDelta: null,
      runDeltaRefusal: null,
      figuresDelta: null,
    };
  }
  const scored = runScore({ experiment, trials });
  const other = baseline && baseline.experiment.id !== experiment.id ? baseline : null;
  const delta = other ? runDelta(other, { experiment, trials }) : null;
  const figures = figuresByVariant({ experiment, trials });
  const figuresOf = new Map(figures.variants.map((one) => [one.index, one.figures]));
  const comparison = other ? compare(other, { experiment, trials }) : null;
  return {
    evalId,
    datasetId,
    variants,
    run: {
      score: scored.score,
      rule: scored.rule,
      figures: figures.run,
      variants: scored.variants.map(({ variant, score }) => ({
        index: variant?.index ?? null,
        params: variant?.params ?? {},
        score: score.score,
        counts: score.counts,
        // A run with no matrix has one entry here: its figures are the ones of the run.
        figures: variant ? (figuresOf.get(variant.index) ?? figures.run) : figures.run,
      })),
    },
    figuresDelta:
      other && comparison?.ok
        ? figureDifferences(other, { experiment, trials }, comparison.cases)
        : null,
    runDelta: delta?.ok ? { score: delta.score } : null,
    runDeltaRefusal: delta && !delta.ok ? { reason: delta.reason, message: delta.message } : null,
  };
}

/** The suite in the wire shape: no hash, and a delta or the reason why there is none. */
function suiteFields({ baselineId, verdict, rows }: SuiteTable) {
  return {
    baselineId,
    verdict,
    evals: rows.map(({ delta, scorers, ...row }) => ({
      evalId: row.evalId,
      name: row.name,
      version: row.number,
      cases: row.cases,
      counts: row.counts,
      score: row.score,
      scorers: scorers.map(({ hash: _, ...scorer }) => scorer),
      delta: delta?.ok ? { score: delta.score, scorers: delta.scorers } : null,
      deltaRefusal: delta && !delta.ok ? { reason: delta.reason, message: delta.message } : null,
    })),
  };
}

/** In the frozen order. */
export function caseCounts(
  experiment: Pick<Experiment, "caseVersions">,
  trials: readonly Pick<Trial, "caseVersionId" | "result">[],
): CaseCounts[] {
  const byCase = trialsByCase(trials);
  return experiment.caseVersions.map((frozen) => ({
    ...frozen,
    counts: countTrials(byCase.get(frozen.versionId) ?? []),
  }));
}

export function trialsByCase<T extends Pick<Trial, "caseVersionId">>(
  trials: readonly T[],
): Map<string, T[]> {
  return Map.groupBy(trials, ({ caseVersionId }) => caseVersionId);
}

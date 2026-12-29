import { statusOf } from "@/lib/views/evals/domain/compare";
import {
  combinationCount,
  currentVersion,
  type EvalDefinition,
} from "@/lib/views/evals/domain/eval";
import { countTrials, type Experiment, type Trial } from "@/lib/views/evals/domain/experiment";
import { startEvalRun } from "@/lib/views/evals/eval-runs";
import type { EvaluatorDeps, HarnessEvaluator } from "./evaluator";
import { variantText } from "./playbook";
import { harnessActor, versionWithText } from "./queries";
import type { HarnessRunRow } from "./schema";
import type { CaseScore, HarnessCase, VariantScore } from "./types";

/**
 * Scores a variant with the project's own agent: one run of the eval on the frozen cases, with the
 * variant's text pinned as the version of the prompt that the agent reads.
 */

/** What a method reads of an answer. */
const OUTPUT_CHARS = 2_000;
/** Where a start that repeats looks for the run that it made before. */
const RECENT_RUNS = 100;

export function createSandboxEvaluator(
  run: HarnessRunRow,
  definition: EvalDefinition,
  deps: EvaluatorDeps,
): HarnessEvaluator {
  const { projectId, organizationId, promptName, datasetId } = run;
  const { experiments } = deps.experiments;
  const startedBy = harnessActor(run.id);
  return {
    kind: "sandbox",
    sandboxRuns(cases) {
      const { matrix, trials } = currentVersion(definition);
      return cases * Math.max(1, combinationCount(matrix)) * Math.max(1, trials);
    },
    async evaluate({ name, cases, variant, ref }) {
      if (ref) {
        const experiment = await experiments.get(projectId, ref.experimentId);
        if (!experiment) return { status: "failed", message: "The eval run was deleted." };
        if (experiment.state !== "completed") return { status: "pending", ref };
        return { status: "completed", score: await scoreOf(experiment, cases, deps) };
      }
      const before = (await experiments.list(projectId, RECENT_RUNS)).find(
        (one) => one.startedBy === startedBy && one.name === name,
      );
      const pinned = before?.changes.prompts?.[promptName];
      if (before && pinned) {
        return {
          status: "pending",
          ref: { experimentId: before.id, promptVersionId: pinned },
        };
      }
      if (!datasetId) return { status: "refused", message: "The run froze no cases." };
      const promptVersionId = await versionWithText(
        run,
        variantText(run.baseText, variant),
        deps.db,
      );
      const started = await startEvalRun(
        { projectId, organizationId },
        {
          eval: definition.id,
          startedBy,
          mayCopyContent: true, // The dataset is fixed: its text was copied with the consent.
          name,
          changes: {
            dataset: datasetId,
            cases: cases.flatMap(({ evalCaseId }) => evalCaseId ?? []),
            prompts: { [promptName]: promptVersionId },
          },
        },
        deps.experiments,
      );
      if (!started.ok) return { status: "refused", message: started.message };
      return { status: "pending", ref: { experimentId: started.experiment.id, promptVersionId } };
    },
  };
}

async function scoreOf(
  experiment: Experiment,
  cases: readonly HarnessCase[],
  deps: EvaluatorDeps,
): Promise<VariantScore> {
  const { experiments } = deps.experiments;
  const outputs = await experiments.outputPreviews(experiment.id, OUTPUT_CHARS);
  const trials = await withoutUnread(experiment, await experiments.trials(experiment.id), deps);
  const byVersion = Map.groupBy(trials, ({ caseVersionId }) => caseVersionId);
  const versions = new Map(
    experiment.caseVersions.map(({ caseId, versionId }) => [caseId, versionId]),
  );
  const scores = cases.map(({ id, evalCaseId }): CaseScore => {
    const own = byVersion.get(versions.get(evalCaseId ?? "") ?? "") ?? [];
    const result = statusOf(countTrials(own));
    // The answer that explains the result: of a trial that failed, when one did.
    const shown = own.find((trial) => trial.result === result && outputs.has(trial.id));
    return {
      caseId: id,
      result,
      reasons: reasonsOf(own),
      output: shown ? (outputs.get(shown.id) ?? null) : null,
    };
  });
  const count = (result: CaseScore["result"]) =>
    scores.filter((score) => score.result === result).length;
  const [passed, failed] = [count("pass"), count("fail")];
  const valid = trials.filter(({ result }) => result === "pass" || result === "fail");
  return {
    passed,
    failed,
    invalid: count("invalid"),
    passRate: passed + failed > 0 ? passed / (passed + failed) : null,
    costUsd: meanOf(valid.map(({ costUsd }) => costUsd)),
    latencyMs: meanOf(valid.map(({ durationMs }) => durationMs)),
    cases: scores,
  };
}

/**
 * A trial whose agent did not get the pinned text tests nothing of the variant (it used the
 * fallback in its code, for example), so its result does not count.
 */
async function withoutUnread(
  experiment: Experiment,
  trials: readonly Trial[],
  { configReads }: EvaluatorDeps,
): Promise<Trial[]> {
  const promptPins = experiment.changes.prompts ?? {};
  const reads = await configReads(
    trials.flatMap(({ sandboxRunId }) => (sandboxRunId ? [{ id: sandboxRunId, promptPins }] : [])),
  );
  return trials.map((trial) => {
    const warning = trial.sandboxRunId ? reads.get(trial.sandboxRunId)?.warning : null;
    if (!warning || trial.result === "invalid") return trial;
    return { ...trial, result: "invalid", reason: warning, scorers: [] };
  });
}

function reasonsOf(trials: readonly Trial[]): string[] {
  const reasons = trials.flatMap(({ reason, scorers }) => [
    ...(reason ? [reason] : []),
    ...scorers.flatMap(({ name, status, reason: why }) =>
      status === "fail" ? [`${name}: ${why}`] : [],
    ),
  ]);
  return [...new Set(reasons)];
}

function meanOf(values: ReadonlyArray<number | null>): number | null {
  const known = values.filter((value) => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}

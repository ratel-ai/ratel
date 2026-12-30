import { statusOf } from "@/lib/views/evals/domain/compare";
import {
  combinationCount,
  currentVersion,
  type EvalDefinition,
} from "@/lib/views/evals/domain/eval";
import { countTrials, type Experiment, type Trial } from "@/lib/views/evals/domain/experiment";
import { startEvalRun } from "@/lib/views/evals/eval-runs";
import { resolveScorers } from "@/lib/views/evals/scorer-library";
import { type EvaluatorDeps, type HarnessEvaluator, hashOf, judgeOf } from "./evaluator";
import { variantText } from "./playbook";
import { harnessActor, versionWithText } from "./queries";
import type { HarnessRunRow } from "./schema";
import type { CaseScore, HarnessCase, VariantScore } from "./types";
import { caseScoreOf, OUTPUT_CHARS, variantScoreOf } from "./variant-score";

/**
 * Scores a variant with the project's own agent: one run of the eval on the frozen cases, with the
 * variant's text pinned as the version of the prompt that the agent reads.
 */

/** Where a start that repeats looks for the run that it made before. */
const RECENT_RUNS = 100;
/** The newest versions of the sandboxes, as the start of an eval run reads them. */
const LATEST_VERSIONS = 100;

export function createSandboxEvaluator(
  run: HarnessRunRow,
  definition: EvalDefinition,
  deps: EvaluatorDeps,
): HarnessEvaluator {
  const { projectId, organizationId, promptName, datasetId } = run;
  if (promptName === null) throw new Error("a sandbox scores only a run with a Catalog prompt");
  const { experiments } = deps.experiments;
  const startedBy = harnessActor(run.id);
  return {
    kind: "sandbox",
    sandboxRuns(cases) {
      const { matrix } = currentVersion(definition);
      return cases * Math.max(1, combinationCount(matrix));
    },
    async scoreKey(variant) {
      const { scorers, sandboxName, sandboxVersionId, ...version } = currentVersion(definition);
      const resolved = await resolveScorers(projectId, scorers, deps.experiments.library);
      const newest = sandboxVersionId
        ? null
        : (await deps.experiments.sandboxes.listVersions(projectId, LATEST_VERSIONS)).find(
            ({ status, name }) => status === "ready" && (!sandboxName || name === sandboxName),
          );
      return hashOf({
        evaluator: "sandbox",
        eval: definition.id,
        params: version.params,
        matrix: version.matrix,
        scorers: resolved.ok ? resolved.scorers : scorers,
        judge: await judgeOf(run, resolved.ok ? resolved.scorers : scorers, deps.experiments.judge),
        agent: sandboxVersionId ?? newest?.id ?? null,
        prompt: promptName,
        text: variantText(run, variant),
      });
    },
    async evaluate({ name, cases, variant, ref }) {
      if (ref && "experimentId" in ref) {
        const ran: Experiment[] = [];
        for (const id of [...(ref.earlier ?? []), ref.experimentId]) {
          const experiment = await experiments.get(projectId, id);
          if (!experiment) return { status: "failed", message: "The eval run was deleted." };
          if (experiment.state !== "completed") return { status: "pending", ref };
          ran.push(experiment);
        }
        if ((ref.cases ?? cases.length) >= cases.length) {
          return { status: "completed", score: await scoreOf(ran, cases, deps) };
        }
      }
      // The cases of a new look get an eval run of their own, with a name of its own.
      const last = ref && "experimentId" in ref ? ref : null;
      const from = last?.cases ?? 0;
      const lookName = last ? `${name}, from case ${from + 1}` : name;
      const refOf = (experimentId: string, promptVersionId: string) => ({
        experimentId,
        promptVersionId,
        cases: cases.length,
        ...(last ? { earlier: [...(last.earlier ?? []), last.experimentId] } : {}),
      });
      const before = (await experiments.list(projectId, RECENT_RUNS)).find(
        (one) => one.startedBy === startedBy && one.name === lookName,
      );
      const pinned = before?.changes.prompts?.[promptName];
      if (before && pinned) return { status: "pending", ref: refOf(before.id, pinned) };
      if (!datasetId) return { status: "refused", message: "The run froze no cases." };
      const promptVersionId = await versionWithText(run, variantText(run, variant), deps.db);
      const started = await startEvalRun(
        { projectId, organizationId },
        {
          eval: definition.id,
          startedBy,
          mayCopyContent: true, // The dataset is fixed: its text was copied with the consent.
          name: lookName,
          changes: {
            // More cases tell more than more answers to one case.
            trials: 1,
            dataset: datasetId,
            cases: cases.slice(from).flatMap(({ evalCaseId }) => evalCaseId ?? []),
            prompts: { [promptName]: promptVersionId },
          },
        },
        deps.experiments,
      );
      if (!started.ok) return { status: "refused", message: started.message };
      return { status: "pending", ref: refOf(started.experiment.id, promptVersionId) };
    },
  };
}

/** One score from the eval runs of all looks. Each case is in one of them. */
async function scoreOf(
  ran: readonly Experiment[],
  cases: readonly HarnessCase[],
  deps: EvaluatorDeps,
): Promise<VariantScore> {
  const scores = new Map<string, CaseScore>();
  const valid: Trial[] = [];
  for (const experiment of ran) {
    const own = new Set(experiment.caseVersions.map(({ caseId }) => caseId));
    const inRun = cases.filter(({ evalCaseId }) => evalCaseId && own.has(evalCaseId));
    const scored = await scoresIn(experiment, inRun, deps);
    for (const score of scored.scores) scores.set(score.caseId, score);
    valid.push(...scored.valid);
  }
  return variantScoreOf(
    cases.map(({ id }) => scores.get(id) ?? notRun(id)),
    valid.map(({ costUsd, durationMs }) => ({ costUsd, latencyMs: durationMs })),
  );
}

function notRun(caseId: string): CaseScore {
  return caseScoreOf({ caseId, result: "invalid", trials: [], scorers: [], shown: null });
}

async function scoresIn(
  experiment: Experiment,
  cases: readonly HarnessCase[],
  deps: EvaluatorDeps,
): Promise<{ scores: CaseScore[]; valid: Trial[] }> {
  const { experiments } = deps.experiments;
  const outputs = await experiments.outputPreviews(experiment.id, OUTPUT_CHARS);
  const trials = await withoutUnread(experiment, await experiments.trials(experiment.id), deps);
  const byVersion = Map.groupBy(trials, ({ caseVersionId }) => caseVersionId);
  const versions = new Map(
    experiment.caseVersions.map(({ caseId, versionId }) => [caseId, versionId]),
  );
  const scores: CaseScore[] = [];
  for (const { id, evalCaseId } of cases) {
    const versionId = versions.get(evalCaseId ?? "") ?? "";
    const own = byVersion.get(versionId) ?? [];
    const result = statusOf(countTrials(own));
    // The trial that explains the result: one that failed, when one did, and with an answer first.
    const alike = own.filter((trial) => trial.result === result);
    const shown = alike.find((trial) => outputs.has(trial.id)) ?? alike[0];
    // One at a time: the tool results of a trial can be large.
    const evidence = shown && (await experiments.trialEvidence(experiment.projectId, shown.id));
    scores.push(
      caseScoreOf({
        caseId: id,
        result,
        trials: own,
        scorers: experiment.scorerSnapshots[versionId] ?? [],
        shown: evidence
          ? { output: outputs.get(shown.id) ?? null, toolCalls: evidence.toolCalls }
          : null,
      }),
    );
  }
  const valid = trials.filter(({ result }) => result === "pass" || result === "fail");
  return { scores, valid };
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

import { currentVersion } from "@/lib/views/evals/domain/eval";
import { isMcpTarget } from "@/lib/views/evals/domain/target";
import type { ExperimentDeps } from "@/lib/views/evals/experiments";
import { coveringEval, type FixTestDeps } from "@/lib/views/fix-tests/start";
import type { HarnessDb } from "./queries";
import type { HarnessRefusal } from "./run";
import { createSandboxEvaluator } from "./sandbox-evaluator";
import type { HarnessRunRow } from "./schema";
import type {
  EvaluationRef,
  EvaluatorKind,
  HarnessCase,
  HarnessVariant,
  VariantScore,
} from "./types";

/**
 * What scores a variant on cases. The arms and the training use the same one, so a score of the
 * training and a score of an arm mean the same.
 */
export interface HarnessEvaluator {
  readonly kind: EvaluatorKind;
  /** The sandbox runs that a scoring of this many cases starts. 0: it starts none. */
  sandboxRuns(cases: number): number;
  /**
   * Starts the scoring, or reads it when `ref` names one that started. `name` is unique in the run:
   * a start that repeats after a process stopped finds the first one.
   */
  evaluate(request: {
    name: string;
    cases: readonly HarnessCase[];
    variant: HarnessVariant;
    ref: EvaluationRef | null;
  }): Promise<Evaluation>;
}

export type Evaluation =
  | { status: "pending"; ref: EvaluationRef }
  | { status: "completed"; score: VariantScore }
  | { status: "refused" | "failed"; message: string };

export type EvaluatorDeps = {
  db: HarnessDb;
  experiments: ExperimentDeps;
  configReads: FixTestDeps["configReads"];
};

/** The one place that decides what scores the runs of a project. */
export async function chooseEvaluator(
  run: Pick<HarnessRunRow, "projectId" | "promptName" | "askedEval">,
  deps: Pick<EvaluatorDeps, "experiments" | "configReads">,
): Promise<{ ok: true; evaluator: EvaluatorKind; evalId: string } | HarnessRefusal> {
  const { projectId, promptName, askedEval } = run;
  const { evals, sandboxes, traces } = deps.experiments;
  if (!(await sandboxes.enabled(projectId))) {
    const message = "Sandboxes are not on for this project, so its agent cannot run the cases.";
    return { ok: false, code: "no_evaluator", message };
  }
  if (!(await traces.readContent(projectId))) {
    const message =
      "The cases are captured text. Turn on content reading in the settings of the project.";
    return { ok: false, code: "no_content_access", message };
  }
  // The agent of a sandbox reads the prompt: an eval of an MCP server runs no agent.
  const definitions = (await evals.list(projectId)).filter(
    (one) => !isMcpTarget(currentVersion(one).target),
  );
  const chosen = askedEval
    ? definitions.find(({ id, name }) => name === askedEval || id === askedEval)
    : await coveringEval(projectId, promptName, definitions, deps);
  if (chosen) return { ok: true, evaluator: "sandbox", evalId: chosen.id };
  const message = askedEval
    ? `There is no sandbox eval named "${askedEval}".`
    : `No sandbox eval is known to use the prompt ${promptName}. Run an eval whose agent reads it with the Ratel SDK, or name the eval.`;
  return { ok: false, code: "no_eval", message };
}

/** The evaluator that the run chose at its start. */
export async function evaluatorOf(
  run: HarnessRunRow,
  deps: EvaluatorDeps,
): Promise<{ ok: true; evaluator: HarnessEvaluator } | HarnessRefusal> {
  if (run.evaluator !== "sandbox") throw new Error("the harness run has no evaluator");
  const definition = (await deps.experiments.evals.list(run.projectId)).find(
    ({ id }) => id === run.evalId,
  );
  if (!definition) return { ok: false, code: "no_eval", message: "The eval of the run is gone." };
  return { ok: true, evaluator: createSandboxEvaluator(run, definition, deps) };
}

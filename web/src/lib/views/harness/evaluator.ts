import { createHash } from "node:crypto";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import {
  currentVersion,
  type EvalDefinition,
  type EvalScorer,
  runProblem,
} from "@/lib/views/evals/domain/eval";
import { buildPredefined, type PredefinedKey } from "@/lib/views/evals/domain/predefined-scorers";
import { isMcpTarget } from "@/lib/views/evals/domain/target";
import type { ExperimentDeps } from "@/lib/views/evals/experiments";
import type { JudgeDeps } from "@/lib/views/evals/judge";
import { resolveScorers } from "@/lib/views/evals/scorer-library";
import { coveringEval, type FixTestDeps } from "@/lib/views/fix-tests/start";
import { createStandInEvaluator, type StandInPorts } from "./evaluators/stand-in";
import type { HarnessDb } from "./queries";
import type { HarnessRefusal } from "./run";
import { createSandboxEvaluator } from "./sandbox-evaluator";
import type { HarnessRunRow } from "./schema";
import { MIN_RULES } from "./thresholds";
import type {
  EvaluationRef,
  EvaluatorKind,
  HarnessCase,
  HarnessVariant,
  StoredSplit,
  VariantScore,
} from "./types";
import type { OwnAgent } from "./untested";

/**
 * What scores a variant on cases. The arms and the training use the same one, so a score of the
 * training and a score of an arm mean the same.
 */
export interface HarnessEvaluator {
  readonly kind: EvaluatorKind;
  /** The sandbox runs that a scoring of this many cases starts. 0: it starts none. */
  sandboxRuns(cases: number): number;
  /**
   * Reads the cases before the training, when the evaluator depends on what the traces have.
   * `systems`: the recorded system prompt of each case that can run, by its id, null for a case with
   * none.
   */
  inspect?(
    split: StoredSplit,
  ): Promise<
    { ok: true; systems: ReadonlyMap<string, string | null>; notes: string[] } | HarnessRefusal
  >;
  /**
   * What decides a score, in one hash: the evaluator, its scorers, the agent and the text of the
   * variant. Two scores of a case with the same key are of the same agent under the same rules.
   */
  scoreKey(variant: HarnessVariant): Promise<string>;
  /**
   * Starts the scoring, or reads it when `ref` names one that started. `name` is unique in the run:
   * a start that repeats after a process stopped finds the first one. The list of cases can be longer
   * than the one that `ref` started, with the same first cases: then only the new ones run.
   */
  evaluate(request: {
    name: string;
    cases: readonly HarnessCase[];
    variant: HarnessVariant;
    ref: EvaluationRef | null;
    /** Keeps what is done until now, so a process that stops loses no answer that was paid. */
    save?(ref: EvaluationRef): Promise<void>;
  }): Promise<Evaluation>;
}

export type Evaluation =
  | { status: "pending"; ref: EvaluationRef }
  | { status: "completed"; score: VariantScore; ref?: EvaluationRef }
  | { status: "refused" | "failed"; message: string };

export type EvaluatorDeps = {
  db: HarnessDb;
  experiments: ExperimentDeps;
  configReads: FixTestDeps["configReads"];
  standIn: StandInPorts;
  /** The approved eval rules of the project (`rules.ts`), as an eval trial runs them. */
  rules(projectId: string): Promise<EvalScorer[]>;
  now: () => Date;
};

/** The hash of `HarnessEvaluator.scoreKey`. */
export function hashOf(parts: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** The model that judges, when a scorer asks one. */
export async function judgeOf(
  run: UsageSubject,
  scorers: readonly EvalScorer[],
  { judge }: JudgeDeps,
): Promise<string | null> {
  if (!scorers.some(({ definition }) => definition.kind === "judge")) return null;
  const found = await judge.judgeFor(run);
  return found && `${found.provider}:${found.model}`;
}

/** Scores the stand-in agent with no eval and too few approved rules: the traces have no expected answer. */
export const DEFAULT_SCORERS: readonly EvalScorer[] = [
  {
    id: "follows_instructions",
    name: "Answer follows the instructions",
    gating: true,
    definition: definitionOf("follows_instructions"),
  },
];

/**
 * The one place that decides what scores the runs of a project: its own agent in a sandbox, else
 * the stand-in agent on the traces. A named eval that has no sandbox still gives its scorers.
 */
export async function chooseEvaluator(
  run: Pick<HarnessRunRow, "projectId" | "organizationId" | "promptName" | "askedEval">,
  deps: Omit<EvaluatorDeps, "db" | "now">,
): Promise<
  | {
      ok: true;
      evaluator: EvaluatorKind;
      evalId: string | null;
      /** The rules that score in place of an eval. The run keeps them: a later change does not mix two sets. */
      rules: EvalScorer[] | null;
      notes: string[];
    }
  | HarnessRefusal
> {
  const { projectId, askedEval } = run;
  const { traces } = deps.experiments;
  if (!(await traces.readContent(projectId))) {
    const message =
      "The cases are captured text. Turn on content reading in the settings of the project.";
    return { ok: false, code: "no_content_access", message };
  }
  const definitions = await agentEvals(projectId, deps);
  const asked = askedEval
    ? definitions.find(({ id, name }) => name === askedEval || id === askedEval)
    : null;
  if (asked === undefined) {
    const message = `There is no sandbox eval named "${askedEval}".`;
    return { ok: false, code: "no_eval", message };
  }
  const own = await ownAgentOf(run, asked ?? null, definitions, deps);
  if (own.ok) return { ok: true, evaluator: "sandbox", evalId: own.evalId, rules: null, notes: [] };
  if (!(await deps.standIn.models(projectId)).agent) {
    const message =
      "The project has no agent that Ratel can run, and no model is configured for a stand-in agent.";
    return { ok: false, code: "no_model", message };
  }
  const approved = asked ? [] : await deps.rules(projectId);
  const rules = approved.length >= MIN_RULES ? approved : null;
  const scorers = await scorersOf(projectId, asked, rules, deps);
  if (!scorers.ok) return scorers;
  const judged = scorers.scorers.some((one) => one.gating && one.definition.kind === "judge");
  if (judged && !(await deps.experiments.judge.judge.judgeFor(run))) {
    const message =
      "No judge is configured, so nothing can score the answers of the stand-in agent. Configure a decision engine, or name an eval that has only checks.";
    return { ok: false, code: "no_judge", message };
  }
  const note = `A stand-in agent of Ratel ran the cases, because ${own.why}.`;
  return { ok: true, evaluator: "stand-in", evalId: asked?.id ?? null, rules, notes: [note] };
}

type OwnAgentDeps = Pick<EvaluatorDeps, "experiments" | "configReads">;

/** The agent of a sandbox reads the prompt: an eval of an MCP server runs no agent. */
async function agentEvals(projectId: string, { experiments }: OwnAgentDeps) {
  return (await experiments.evals.list(projectId)).filter(
    (one) => !isMcpTarget(currentVersion(one).target),
  );
}

/** The eval that runs the project's own agent in a sandbox with the prompt of the run. */
async function ownAgentOf(
  { projectId, promptName }: Pick<HarnessRunRow, "projectId" | "promptName">,
  asked: EvalDefinition | null,
  definitions: readonly EvalDefinition[],
  deps: OwnAgentDeps,
): Promise<OwnAgent> {
  if (!(await deps.experiments.sandboxes.enabled(projectId))) {
    return { ok: false, missing: "sandbox", why: "sandboxes are not on for this project" };
  }
  // A sandbox gets the text of a variant as a version of the prompt, so it needs one.
  if (promptName === null) {
    const why =
      "the run has no Catalog prompt, and your own agent can read a new text only through one";
    return { ok: false, missing: "prompt", why };
  }
  const chosen = asked ?? (await coveringEval(projectId, promptName, definitions, deps));
  if (chosen) return { ok: true, evalId: chosen.id };
  const why = `no sandbox eval is known to use the prompt ${promptName}. To score with your own agent, run an eval whose agent reads it with the Ratel SDK, or name the eval`;
  return { ok: false, missing: "eval", why };
}

/** Whether a new run like this one would use the project's own agent. */
export async function ownAgentNow(
  run: Pick<HarnessRunRow, "projectId" | "promptName">,
  deps: OwnAgentDeps,
): Promise<OwnAgent> {
  return ownAgentOf(run, null, await agentEvals(run.projectId, deps), deps);
}

/** The evaluator that the run chose at its start. */
export async function evaluatorOf(
  run: HarnessRunRow,
  deps: EvaluatorDeps,
): Promise<{ ok: true; evaluator: HarnessEvaluator } | HarnessRefusal> {
  if (!run.evaluator) throw new Error("the harness run has no evaluator");
  const definition = run.evalId
    ? (await deps.experiments.evals.list(run.projectId)).find(({ id }) => id === run.evalId)
    : null;
  if (definition === undefined || (run.evaluator === "sandbox" && !definition)) {
    return { ok: false, code: "no_eval", message: "The eval of the run is gone." };
  }
  if (run.evaluator === "sandbox" && definition) {
    return { ok: true, evaluator: createSandboxEvaluator(run, definition, deps) };
  }
  const scorers = await scorersOf(run.projectId, definition, run.rules, deps);
  if (!scorers.ok) return scorers;
  const { db, now, standIn, experiments } = deps;
  const ports = { ...standIn, db, now, judge: experiments.judge };
  return { ok: true, evaluator: createStandInEvaluator(run, scorers.scorers, ports) };
}

/** The scorers of the run: of its eval, else the approved rules that it kept, else the default judge. */
export async function runScorers(
  run: Pick<HarnessRunRow, "projectId" | "evalId" | "rules">,
  deps: Pick<EvaluatorDeps, "experiments">,
): ReturnType<typeof scorersOf> {
  const definition = run.evalId
    ? (await deps.experiments.evals.list(run.projectId)).find(({ id }) => id === run.evalId)
    : null;
  if (definition === undefined) {
    return { ok: false, code: "no_eval", message: "The eval of the run is gone." };
  }
  return scorersOf(run.projectId, definition, run.rules, deps);
}

async function scorersOf(
  projectId: string,
  definition: EvalDefinition | null,
  rules: readonly EvalScorer[] | null,
  { experiments }: Pick<EvaluatorDeps, "experiments">,
): Promise<{ ok: true; scorers: readonly EvalScorer[] } | HarnessRefusal> {
  if (!definition) return { ok: true, scorers: rules ?? DEFAULT_SCORERS };
  const version = currentVersion(definition);
  const problem = runProblem(version);
  if (problem) return { ok: false, code: "no_scorer", message: problem };
  const resolved = await resolveScorers(projectId, version.scorers, experiments.library);
  return resolved.ok ? resolved : { ok: false, code: "no_scorer", message: resolved.message };
}

function definitionOf(key: PredefinedKey): EvalScorer["definition"] {
  const built = buildPredefined(key, {});
  if (!built.ok) throw new Error(built.message);
  return built.definition;
}

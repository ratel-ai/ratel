import { createHash } from "node:crypto";
import type { TextRequest } from "@/lib/contracts/models";
import { featureRow, type HarnessFeatureId } from "@/lib/readings/models/features";
import { runInputOf } from "@/lib/views/evals/domain/case";
import type { HarnessTrainer, TrainerContext, TrainerStep } from "../../trainer";
import type { CaseScore, HarnessCase, Playbook, VariantScore } from "../../types";
import { applyEdits, lessonsOf, type PlaybookEdit, removals } from "./edits";
import { curateRequest, readAdditions, readReflection, reflectRequest } from "./prompts";

/**
 * The loop of ACE. It scores the recorded answers of the validation cases: they are the baseline. Then,
 * batch by batch, it runs train cases with the playbook of that moment (with no lesson yet, the
 * recorded answers are the runs), reflects on each result, and curates the lessons
 * into the playbook. It scores the playbook on the validation cases every few batches, and hands
 * back the one that scored best: a later playbook is longer and can be worse.
 *
 * Each step does one thing that costs money, so a step that runs again pays for that one again.
 */

/** The train cases that share one version of the playbook. */
const BATCH = 4;
/** The batches between two scorings on the validation cases. */
const VALIDATE_EVERY = 2;
/** The times that the method reads each train case. */
const MAX_PASSES = 3;
/** The cases that an agent answers in one training. */
export const EVAL_BUDGET = 150;
/** The model cost of one training. */
export const MODEL_BUDGET_USD = 5;
/** The failed model calls in a row that end the training. */
export const MAX_MODEL_ERRORS = 3;

const REFLECT = "harness_ace_reflect";
const CURATE = "harness_ace_curate";

type Phase = "baseline" | "attempt" | "reflect" | "curate" | "validate" | "done";

/** Why the training ended. */
type Stop =
  | "no_text"
  | "no_valid_case"
  | "nothing_to_gain"
  | "trained"
  | "eval_budget"
  | "eval_refused"
  | "model_budget"
  | "model_errors";

type Validated = { passed: number; valid: number };

export type AceState = {
  phase: Phase;
  playbook: Playbook;
  nextId: number;
  /** The train cases of this pass, in their order, and the ones that are done. */
  pass: number;
  order: string[];
  cursor: number;
  /** The lessons as they were when the pass began: a pass that changes none is the last. */
  passBegan: string[];
  /** The results of the open batch, the ones that are read, and what they taught. */
  results: CaseScore[];
  read: number;
  lessons: string[];
  /** The batches since the last scoring on the validation cases. */
  batches: number;
  /** The lessons that were scored last. */
  scored: string[];
  baseline: (Validated & { results: Record<string, CaseScore["result"]> }) | null;
  /** `gain`: the validation cases that it won against the baseline, less the ones that it lost. */
  best: (Validated & { gain: number; playbook: Playbook }) | null;
  evalCases: number;
  /** What the calls cost. A call that failed counts as its cap: it may be charged. */
  modelUsd: number;
  modelErrors: number;
  /** The model answers that could not be used. */
  skipped: number;
  stopped: Stop | null;
};

/** The names are what a run shows when its training fails (`run.ts` keeps only the kind). */
class NoModelForAce extends Error {}
class ModelCallsFailed extends Error {}

export function createAceTrainer(): HarnessTrainer<AceState> {
  return { method: "ace", kind: "playbook", setup, step, finalize };
}

async function setup(context: TrainerContext): Promise<AceState> {
  return {
    phase: "baseline",
    playbook: { items: [] },
    nextId: 1,
    pass: 1,
    order: orderOf(context, 1),
    cursor: 0,
    passBegan: [],
    results: [],
    read: 0,
    lessons: [],
    batches: 0,
    scored: [],
    baseline: null,
    best: null,
    evalCases: 0,
    modelUsd: 0,
    modelErrors: 0,
    skipped: 0,
    stopped: null,
  };
}

async function step(state: AceState, context: TrainerContext): Promise<TrainerStep<AceState>> {
  switch (state.phase) {
    case "baseline":
      return scoreBaseline(state, context);
    case "attempt":
      return attempt(state, context);
    case "reflect":
      return reflect(state, context);
    case "curate":
      return curate(state, context);
    case "validate":
      return validate(state, context);
    case "done":
      return { state, next: "finalize" };
  }
}

async function finalize({ best, baseline }: AceState) {
  if (!best || !baseline) return null;
  const lessons = best.playbook.items.length;
  return {
    kind: "playbook" as const,
    playbook: best.playbook,
    summary: `${lessons} ${lessons === 1 ? "lesson" : "lessons"}. Passes ${best.passed} of ${best.valid} validation cases. The baseline passes ${baseline.passed} of ${baseline.valid}.`,
  };
}

async function scoreBaseline(
  state: AceState,
  context: TrainerContext,
): Promise<TrainerStep<AceState>> {
  const cases = readable(context.validation);
  if (cases.length === 0 || state.order.length === 0) return done(state, "no_text");
  const evaluation = await context.recorded(cases);
  if (evaluation.status === "pending") return { state, next: "wait" };
  if (evaluation.status === "refused") return done(state, "eval_refused");
  const { score } = evaluation;
  const results = Object.fromEntries(score.cases.map(({ caseId, result }) => [caseId, result]));
  const next: AceState = {
    ...state,
    phase: "attempt",
    baseline: { ...validatedOf(score), results },
  };
  if (score.passed + score.failed === 0) return done(next, "no_valid_case");
  if (score.failed === 0) return done(next, "nothing_to_gain");
  return go(next);
}

/** Runs the next train cases with the playbook as it is now. */
async function attempt(state: AceState, context: TrainerContext): Promise<TrainerStep<AceState>> {
  if (state.cursor >= state.order.length) return nextPass(state, context);
  const batch = casesOf(context.train, state.order.slice(state.cursor, state.cursor + BATCH));
  // What a batch teaches is worth nothing without the scoring after it, so both must fit.
  const evals = batch.length + readable(context.validation).length;
  if (state.evalCases + evals > EVAL_BUDGET) return stop(state, "eval_budget");
  const calls = batch.length * capOf(REFLECT) + capOf(CURATE);
  if (state.modelUsd + calls > MODEL_BUDGET_USD) return stop(state, "model_budget");

  const isEmpty = state.playbook.items.length === 0;
  const evaluation = isEmpty
    ? await context.recorded(batch)
    : await context.evaluate(batch, { prompt: null, playbook: state.playbook });
  if (evaluation.status === "pending") return { state, next: "wait" };
  if (evaluation.status === "refused") return stop(state, "eval_refused");
  return go({
    ...state,
    phase: "reflect",
    cursor: state.cursor + batch.length,
    evalCases: state.evalCases + (isEmpty ? 0 : batch.length),
    // A case that nothing could score teaches nothing.
    results: evaluation.score.cases.filter(({ result }) => result !== "invalid"),
    read: 0,
    lessons: [],
  });
}

function nextPass(state: AceState, context: TrainerContext): TrainerStep<AceState> {
  const lessons = lessonsOf(state.playbook);
  if (state.pass >= MAX_PASSES || same(lessons, state.passBegan)) return stop(state, "trained");
  const pass = state.pass + 1;
  return go({ ...state, pass, order: orderOf(context, pass), cursor: 0, passBegan: lessons });
}

/** The Reflector: reads one case and its result. Its verdicts count, and its lessons wait. */
async function reflect(state: AceState, context: TrainerContext): Promise<TrainerStep<AceState>> {
  const result = state.results[state.read];
  if (!result) return go({ ...state, phase: "curate" });
  const [one] = casesOf(context.train, [result.caseId]);
  if (!one?.content) return go({ ...state, read: state.read + 1 });
  const request = reflectRequest({
    prompt: context.baseline.text,
    input: runInputOf(one.content),
    expected: one.content.expectedOutput,
    result,
    playbook: state.playbook,
  });
  return ask(state, context, REFLECT, request, (paid, text) => {
    const reflection = text === null ? null : readReflection(text);
    const next = { ...paid, read: paid.read + 1 };
    if (!reflection) return { ...next, skipped: next.skipped + 1 };
    const counts: PlaybookEdit[] = [
      ...reflection.helpful.map((id) => ({
        op: "count" as const,
        id,
        counter: "helpful" as const,
      })),
      ...reflection.harmful.map((id) => ({
        op: "count" as const,
        id,
        counter: "harmful" as const,
      })),
    ];
    const counted = applyEdits(next, counts);
    return {
      ...next,
      ...applyEdits(counted, removals(counted.playbook)),
      lessons: [...next.lessons, ...reflection.lessons],
    };
  });
}

/** The Curator: says which lessons are new. Each one is an item of its own. */
async function curate(state: AceState, context: TrainerContext): Promise<TrainerStep<AceState>> {
  if (state.lessons.length === 0) return go(afterBatch(state));
  const request = curateRequest(state.playbook, state.lessons);
  return ask(state, context, CURATE, request, (paid, text) => {
    const additions = text === null ? null : readAdditions(text);
    const next = afterBatch(paid);
    if (!additions) return { ...next, skipped: next.skipped + 1 };
    const adds = additions.map((lesson) => ({ op: "add" as const, text: lesson }));
    return { ...next, ...applyEdits(next, adds) };
  });
}

function afterBatch(state: AceState): AceState {
  const batches = state.batches + 1;
  const phase = batches >= VALIDATE_EVERY ? "validate" : "attempt";
  return { ...state, batches, phase, results: [], read: 0, lessons: [] };
}

/** Scores the playbook on the validation cases, and keeps it when it is the best one. */
async function validate(state: AceState, context: TrainerContext): Promise<TrainerStep<AceState>> {
  const lessons = lessonsOf(state.playbook);
  const goOn = (next: AceState): TrainerStep<AceState> =>
    go({ ...next, batches: 0, phase: next.stopped ? "done" : "attempt" });
  if (lessons.length === 0 || same(lessons, state.scored) || !state.baseline) return goOn(state);
  const cases = readable(context.validation);
  if (state.evalCases + cases.length > EVAL_BUDGET) return done(state, "eval_budget");
  const evaluation = await context.evaluate(cases, { prompt: null, playbook: state.playbook });
  if (evaluation.status === "pending") return { state, next: "wait" };
  if (evaluation.status === "refused") return done(state, "eval_refused");
  const gain = gainOf(evaluation.score, state.baseline.results);
  const better = gain > (state.best?.gain ?? 0);
  return goOn({
    ...state,
    evalCases: state.evalCases + cases.length,
    scored: lessons,
    best: better
      ? { ...validatedOf(evaluation.score), gain, playbook: state.playbook }
      : state.best,
  });
}

/**
 * One model call. `use` gets null for an answer that this case does not have (a refusal, a cut
 * answer), and the training goes on without it.
 */
async function ask(
  state: AceState,
  context: TrainerContext,
  feature: HarnessFeatureId,
  request: TextRequest,
  use: (state: AceState, text: string | null) => AceState,
): Promise<TrainerStep<AceState>> {
  if (state.modelErrors >= MAX_MODEL_ERRORS) {
    if (state.best) return done(state, "model_errors");
    throw new ModelCallsFailed("the model calls of the training fail");
  }
  // The cap must fit before the call. After it, only what the call cost counts.
  const cap = capOf(feature);
  if (state.modelUsd + cap > MODEL_BUDGET_USD) return stop(state, "model_budget");
  let reply: Awaited<ReturnType<TrainerContext["complete"]>>;
  try {
    reply = await context.complete(feature, { effort: "low", ...request });
  } catch {
    // The call may be charged, so it counts. The next job asks again.
    return {
      state: { ...state, modelUsd: state.modelUsd + cap, modelErrors: state.modelErrors + 1 },
      next: "wait",
    };
  }
  const answered = { ...state, modelUsd: state.modelUsd + reply.costUsd, modelErrors: 0 };
  if (reply.ok) return go(use(answered, reply.text));
  if (reply.reason === "no_model") throw new NoModelForAce(reply.message);
  if (reply.reason === "budget") return stop(state, "model_budget");
  return go(use(reply.reason === "over_cap" ? state : answered, null));
}

function go(state: AceState): TrainerStep<AceState> {
  return { state, next: "continue" };
}

/** Learns no more. What is not scored yet gets its scoring first. */
function stop(state: AceState, stopped: Stop): TrainerStep<AceState> {
  return go({ ...state, stopped, phase: "validate" });
}

function done(state: AceState, stopped: Stop): TrainerStep<AceState> {
  return go({ ...state, stopped: state.stopped ?? stopped, phase: "done" });
}

/**
 * The cases won against the baseline, less the ones lost. Only the cases that both could be scored
 * on count: a case that the sandbox lost says nothing about a playbook.
 */
function gainOf(score: VariantScore, baseline: Record<string, CaseScore["result"]>): number {
  return score.cases.reduce((gain, { caseId, result }) => {
    const before = baseline[caseId];
    if (result === "pass" && before === "fail") return gain + 1;
    if (result === "fail" && before === "pass") return gain - 1;
    return gain;
  }, 0);
}

function validatedOf({ passed, failed }: VariantScore): Validated {
  return { passed, valid: passed + failed };
}

/** A case without its text cannot run and teaches nothing. */
function readable(cases: readonly HarnessCase[]): HarnessCase[] {
  return cases.filter(({ content }) => content !== null);
}

function casesOf(cases: readonly HarnessCase[], ids: readonly string[]): HarnessCase[] {
  return ids.flatMap((id) => cases.find((one) => one.id === id) ?? []);
}

/** The train cases of a pass: the same seed gives the same order. */
function orderOf({ train, seed }: TrainerContext, pass: number): string[] {
  const rank = (id: string) =>
    createHash("sha256")
      .update(JSON.stringify([seed, pass, id]))
      .digest("hex");
  return readable(train)
    .map(({ id }) => ({ id, rank: rank(id) }))
    .sort((left, right) => (left.rank < right.rank ? -1 : 1))
    .map(({ id }) => id);
}

function same(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((text, index) => text === right[index]);
}

function capOf(feature: HarnessFeatureId): number {
  return featureRow(feature).maxCallUsd ?? 0;
}

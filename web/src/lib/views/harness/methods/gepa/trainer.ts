import { featureRow } from "@/lib/readings/models/features";
import {
  BASELINE,
  type HarnessTrainer,
  type TrainerContext,
  type TrainerReply,
  type TrainerStep,
} from "../../trainer";
import type { HarnessCase, HarnessVariant, VariantScore } from "../../types";
import {
  bestPrompt,
  nextParent,
  type PoolPrompt,
  passedCases,
  scoredCases,
  trainBatch,
} from "./pool";
import { REFLECT_FEATURE, readPrompt, reflect } from "./reflect";

/**
 * The loop of GEPA (Agrawal et al., github.com/gepa-ai/gepa), as Hermit's evolver runs it. The live
 * prompt starts the pool, with the score of the answers that the traces recorded. It never runs again. Then each iteration
 *
 * 1. takes a parent from the pool and scores it on a small batch of training cases,
 * 2. gives a model the parent and the cases that failed, and gets a child,
 * 3. scores the child on the same batch, and drops it when it does not pass more cases,
 * 4. scores the child that is left on the validation cases, and adds it to the pool.
 *
 * Each step asks for one scoring or one model call, so a run that stops loses little.
 */

export type GepaLimits = {
  /** The cases that a run may score: one case with one prompt is one. */
  evalBudget: number;
  /** The most that the model calls of a run may cost. */
  modelCapUsd: number;
  /** The training cases of one iteration. */
  batchSize: number;
};

export const GEPA_LIMITS: GepaLimits = { evalBudget: 200, modelCapUsd: 5, batchSize: 3 };

/** The model calls in a row that gave no prompt. */
export const MAX_MODEL_FAILURES = 3;

export type GepaState = {
  phase: "baseline" | "parent" | "reflect" | "child" | "validate";
  iteration: number;
  parent: number;
  child: string | null;
  pool: PoolPrompt[];
  /** The validation cases that count: the ones that have a result with the live prompt. */
  counted: string[];
  evals: number;
  /** What the calls cost. A call that failed counts as its cap: it may be charged. */
  modelUsd: number;
  modelFailures: number;
};

type Step = TrainerStep<GepaState>;

export function createGepaTrainer(limits: GepaLimits = GEPA_LIMITS): HarnessTrainer<GepaState> {
  // A call costs at most the cap of its feature, so it is made only when the cap still fits.
  const callCap = featureRow(REFLECT_FEATURE).maxCallUsd ?? Number.POSITIVE_INFINITY;
  const modelBudgetUsed = (state: GepaState) => state.modelUsd + callCap > limits.modelCapUsd;

  /** The live prompt gets the scores of the recorded answers: no agent runs. They count as evals, so the loop ends. */
  const score = (
    cases: readonly HarnessCase[],
    variant: HarnessVariant,
    context: TrainerContext,
  ) => (variant === BASELINE ? context.recorded(cases) : context.evaluate(cases, variant));

  /** Scores inside the eval budget, and goes on with the score. */
  async function scored(
    state: GepaState,
    cases: readonly HarnessCase[],
    variant: HarnessVariant,
    context: TrainerContext,
    goOn: (state: GepaState, score: VariantScore) => Step,
  ): Promise<Step> {
    const evals = state.evals + cases.length;
    if (evals > limits.evalBudget) return budgetUsed(state);
    const answer = await score(cases, variant, context);
    if (answer.status === "pending") return { state, next: "wait" };
    if (answer.status === "refused") return ends(state, answer.message);
    return goOn({ ...state, evals }, answer.score);
  }

  function budgetUsed(state: GepaState): Step {
    return ends(state, `The budget of ${limits.evalBudget} scored cases is used.`);
  }

  /** Starts an iteration only when the budget has room for all of it. */
  function iterate(state: GepaState, context: TrainerContext): Step {
    if (state.pool[bestPrompt(state.pool)]?.passed.length === state.counted.length) {
      return ends(state, "A prompt passes every validation case, so no rewrite can do better.");
    }
    if (modelBudgetUsed(state)) {
      return ends(state, `The model budget of ${limits.modelCapUsd} USD is used.`);
    }
    const batch = Math.min(limits.batchSize, context.train.length);
    if (state.evals + 2 * batch + context.validation.length > limits.evalBudget) {
      return budgetUsed(state);
    }
    const iteration = state.iteration + 1;
    const parent = nextParent(state.pool, context.seed, iteration);
    return {
      state: { ...state, phase: "parent", iteration, parent, child: null },
      next: "continue",
    };
  }

  async function rewrite(state: GepaState, context: TrainerContext): Promise<Step> {
    const parent = parentOf(state);
    const batch = batchOf(state, context);
    // The first score of the same cases and prompt: nothing runs again.
    const before = await score(batch, variantOf(state), context);
    if (before.status === "pending") return { state, next: "wait" };
    if (before.status === "refused") return ends(state, before.message);
    const failures = before.score.cases.flatMap((score) => {
      const one = batch.find(({ id }) => id === score.caseId);
      return one && score.result === "fail" ? [{ case: one, score }] : [];
    });
    const modelFailures = state.modelFailures + 1;
    const gaveUp = modelFailures >= MAX_MODEL_FAILURES;
    let reply: TrainerReply;
    try {
      reply = await reflect(parent.text, failures, context.complete);
    } catch (err) {
      // A call that throws may be charged, so its cap counts. Only the kind: an error can quote a trace.
      const kind = err instanceof Error ? err.constructor.name : typeof err;
      const failed = { ...state, modelUsd: state.modelUsd + callCap, modelFailures };
      return gaveUp || modelBudgetUsed(failed)
        ? ends(failed, `The model call failed (${kind}).`)
        : { state: failed, next: "wait" };
    }
    if (!reply.ok && ["no_model", "over_cap", "budget"].includes(reply.reason)) {
      return ends(state, reply.message);
    }
    const asked = { ...state, modelUsd: state.modelUsd + reply.costUsd };
    const child = reply.ok ? readPrompt(reply.text) : null;
    if (!child) {
      const failed = { ...asked, modelFailures };
      const why = reply.ok ? "The answer had no prompt." : reply.message;
      return gaveUp ? ends(failed, why) : iterate(failed, context);
    }
    const answered = { ...asked, modelFailures: 0 };
    if (state.pool.some(({ text }) => text.trim() === child)) return iterate(answered, context);
    return { state: { ...answered, phase: "child", child }, next: "continue" };
  }

  return {
    method: "gepa",
    kind: "prompt",
    async setup({ baseline }) {
      return {
        phase: "baseline",
        iteration: -1,
        parent: 0,
        child: null,
        pool: [{ text: baseline.text, parent: null, passed: [] }],
        counted: [],
        evals: 0,
        modelUsd: 0,
        modelFailures: 0,
      };
    },

    async step(state, context) {
      switch (state.phase) {
        case "baseline":
          if (!context.baseline.text.trim()) {
            return ends(state, "The prompt has no stored text, so there is nothing to rewrite.");
          }
          return scored(state, context.validation, BASELINE, context, (next, score) => {
            const counted = scoredCases(score);
            if (counted.length === 0) {
              return ends(next, "No validation case could be scored with the live prompt.");
            }
            const passed = passedCases(score, counted);
            const pool = [{ ...parentOf(next), passed }];
            return iterate({ ...next, counted, pool }, context);
          });
        case "parent":
          return scored(state, batchOf(state, context), variantOf(state), context, (next, score) =>
            score.failed > 0
              ? { state: { ...next, phase: "reflect" }, next: "continue" }
              : iterate(next, context),
          );
        case "reflect":
          return rewrite(state, context);
        case "child": {
          const batch = batchOf(state, context);
          const before = await score(batch, variantOf(state), context);
          if (before.status === "pending") return { state, next: "wait" };
          if (before.status === "refused") return ends(state, before.message);
          return scored(state, batch, childOf(state), context, (next, score) => {
            const counted = scoredCases(before.score);
            const better =
              passedCases(score, counted).length > passedCases(before.score, counted).length;
            return better
              ? { state: { ...next, phase: "validate" }, next: "continue" }
              : iterate(next, context);
          });
        }
        case "validate":
          return scored(state, context.validation, childOf(state), context, (next, score) => {
            const { text } = childOf(state).prompt;
            const passed = passedCases(score, next.counted);
            const pool = [...next.pool, { text, parent: next.parent, passed }];
            return iterate({ ...next, pool }, context);
          });
      }
    },

    async finalize({ pool, counted }) {
      const at = bestPrompt(pool);
      const [best, live] = [pool[at], pool[0]];
      if (at === 0 || !best || !live) return null;
      return {
        kind: "prompt",
        text: best.text,
        summary: `Passed ${best.passed.length} of ${counted.length} validation cases. The live prompt passed ${live.passed.length}.`,
      };
    },
  };

  function batchOf({ iteration }: GepaState, { train, seed }: TrainerContext): HarnessCase[] {
    return trainBatch(train, limits.batchSize, seed, iteration);
  }
}

function ends(state: GepaState, reason: string): Step {
  return { state, next: "finalize", reason };
}

function parentOf({ pool, parent }: GepaState): PoolPrompt {
  const prompt = pool[parent];
  if (!prompt) throw new Error("the parent is not in the pool");
  return prompt;
}

function variantOf(state: GepaState): HarnessVariant {
  return state.parent === 0 ? BASELINE : { prompt: { text: parentOf(state).text }, playbook: null };
}

function childOf({ child }: GepaState) {
  if (child === null) throw new Error("the iteration has no child");
  return { prompt: { text: child }, playbook: null };
}

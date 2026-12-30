import { getLogger } from "@/lib/platform/logger";
import { featureRow } from "@/lib/readings/models/features";
import {
  bestOf,
  compare,
  type Finalist,
  finalistsOf,
  HARD_CASES,
  hardestFirst,
  MAX_CANDIDATES,
  MODEL_CAP_USD,
} from "./plan";
import { storeCandidate } from "./queries";
import type { HarnessCases, HarnessDeps } from "./run";
import type { HarnessRunRow } from "./schema";
import {
  type Attempt,
  type CandidateDraft,
  type Proposal,
  type ScoredCase,
  type TrainerContext,
  type TrainerEvaluation,
  type TrainerReply,
  variantOf,
} from "./trainer";
import type { HarnessMethodId, MethodProgress } from "./types";

/**
 * The training of a run, the same for each method (ADR-0039, decision 7):
 *
 * 1. Score the recorded answers of the training and the validation cases. No agent runs.
 * 2. Choose the hard cases among the training cases that failed.
 * 3. Ask the method for a candidate and score it on the hard cases, up to `MAX_CANDIDATES` times.
 *    Stop when a candidate fails none of them.
 * 4. Score the best candidates on the validation cases. The split chose those cases with no look at
 *    a result, so a candidate that was only lucky on the hard cases does not win.
 * 5. The winner is the best one there, and only when it beats the recorded answers.
 *
 * What is saved is the candidates. Every score is kept by its cases and its text (`batches.ts`), so
 * a job that starts again reads each one and pays for none of them a second time.
 */

/** No method trains for ever. */
export const MAX_STEPS = 500;
/** The failures in a row: enough for a short failure of a vendor. */
export const MAX_ERRORS = 3;
/** The model calls in a row that gave no answer. */
export const MAX_MODEL_FAILURES = 3;

type Plan = {
  /** The state of the method. */
  method: unknown;
  proposals: Proposal[];
  /** Why no more candidates come. */
  ended: string | null;
  /** What the calls of the method cost. A call that failed counts as its cap: it may be charged. */
  modelUsd: number;
  modelFailures: number;
};

type Step =
  | { next: "continue" | "wait"; plan: Plan }
  | { next: "done"; plan: Plan; draft: CandidateDraft | null; message: string; unread?: true };

const logger = getLogger("harness/train");

/** Trains until the end, until a score is not ready, or until the job has no more time. */
export async function trainMethod(
  run: HarnessRunRow,
  id: HarnessMethodId,
  cases: HarnessCases,
  deadline: number,
  save: (progress: MethodProgress) => Promise<void>,
  deps: HarnessDeps,
): Promise<void> {
  let progress: MethodProgress = run.progress[id] ?? { phase: "training", steps: 0 };
  if (progress.phase !== "training") return;
  try {
    const trainer = deps.methods[id].trainer();
    let plan = (progress.state as Plan | undefined) ?? {
      method: trainer.setup({ playbook: run.basePlaybook }),
      proposals: [],
      ended: null,
      modelUsd: 0,
      modelFailures: 0,
    };
    const step = stepper(run, id, cases, deps);
    for (;;) {
      if (deps.now().getTime() > deadline) return;
      if (progress.steps >= MAX_STEPS) plan = { ...plan, ended: "The training took too long." };
      const done = await step(plan);
      plan = done.plan;
      if (done.next === "done") {
        const { draft, message, unread } = done;
        const kept = draft && (await storeCandidate(run, id, draft, deps.db));
        const { steps } = progress;
        await save({ phase: "done", steps, state: plan, ...(kept ? {} : { message, unread }) });
        return;
      }
      // A step that waits runs again: it is not one more step.
      const steps = progress.steps + (done.next === "wait" ? 0 : 1);
      progress = { phase: "training", steps, state: plan };
      await save(progress);
      if (done.next === "wait") return;
    }
  } catch (err) {
    const errors = (progress.errors ?? 0) + 1;
    logger.error(
      { err, project_id: run.projectId, run_id: run.id, method: id, errors },
      "harness training step failed",
    );
    // Only the kind: the text of an error can quote a trace.
    const message = `The training failed ${errors} times (${kindOf(err)}).`;
    await save(
      errors < MAX_ERRORS
        ? { ...progress, errors }
        : { ...progress, errors, phase: "failed", message },
    );
  }
}

/** One step of the plan. It keeps the scores that it read, for the other steps of the job. */
function stepper(
  run: HarnessRunRow,
  id: HarnessMethodId,
  { train, validation }: HarnessCases,
  deps: HarnessDeps,
): (plan: Plan) => Promise<Step> {
  const trainer = deps.methods[id].trainer();
  const onHard = new Map<Proposal, Attempt>();
  let recorded: TrainerEvaluation = { status: "pending" };

  return async (plan) => {
    if (recorded.status !== "scored") {
      recorded = await deps.scoreRecorded(run, [...train, ...validation]);
    }
    if (recorded.status === "pending") return { next: "wait", plan };
    if (recorded.status === "refused") return notLearned(plan, recorded.message);
    const before = new Map(recorded.score.cases.map((score) => [score.caseId, score]));
    const learnFrom = train.flatMap((one): ScoredCase[] => {
      const score = before.get(one.id);
      return score && score.result !== "invalid" ? [{ case: one, score }] : [];
    });
    const has = (cases: ReadonlyArray<{ id: string }>, result: string) =>
      cases.some((one) => before.get(one.id)?.result === result);
    if (learnFrom.length === 0 || !(has(validation, "pass") || has(validation, "fail"))) {
      return notLearned(plan, "No recorded answer could be scored.");
    }
    if (!has(train, "fail")) {
      return noCandidate(plan, "No recorded answer of the training cases fails.");
    }
    if (!has(validation, "fail")) {
      return noCandidate(
        plan,
        "The recorded answers pass all validation cases, so no candidate can do better.",
      );
    }
    const hard = hardestFirst(learnFrom, run.seed).slice(0, HARD_CASES);
    const hardCases = hard.map((one) => one.case);

    const attempts: Attempt[] = [];
    for (const proposal of plan.proposals) {
      let attempt = onHard.get(proposal);
      if (!attempt) {
        const answer = await deps.evaluate(run, hardCases, variantOf(proposal));
        if (answer.status === "pending") return { next: "wait", plan };
        if (answer.status === "refused") {
          // The candidate has no score, so it does not count.
          const proposals = plan.proposals.filter((one) => one !== proposal);
          return { next: "continue", plan: { ...plan, proposals, ended: answer.message } };
        }
        attempt = { proposal, score: answer.score };
        onHard.set(proposal, attempt);
      }
      attempts.push(attempt);
    }
    const last = attempts.at(-1)?.score;
    const isOver =
      plan.ended !== null ||
      attempts.length >= MAX_CANDIDATES ||
      (last && last.failed === 0 && last.passed > 0);
    if (!isOver) {
      const context = { train: learnFrom, hard, attempts };
      return proposeNext(plan, context);
    }
    if (attempts.length === 0) return notLearned(plan, plan.ended ?? "");

    const finalists: Finalist[] = [];
    let isWaiting = false;
    let refusal = "";
    for (const attempt of finalistsOf(attempts)) {
      const answer = await deps.evaluate(run, validation, variantOf(attempt.proposal));
      if (answer.status === "pending") isWaiting = true;
      if (answer.status === "refused") refusal = answer.message;
      if (answer.status === "scored") finalists.push({ attempt, score: answer.score });
    }
    if (isWaiting) return { next: "wait", plan };
    const best = bestOf(finalists.map((one) => compare(one, before)));
    if (!best) return notLearned(plan, refusal);
    const counts = `passed ${best.passed} of ${best.of} validation cases. The recorded answers passed ${best.before}.`;
    if (best.passed <= best.before) {
      const message = `The run found nothing better than the agent as it is. The best candidate ${counts}`;
      return { next: "done", plan, draft: null, message };
    }
    const draft = { ...best.finalist.attempt.proposal, summary: `It ${counts}` };
    const message = "The candidate changes nothing.";
    return { next: "done", plan, draft, message };
  };

  async function proposeNext(
    plan: Plan,
    cases: Pick<TrainerContext, "train" | "hard" | "attempts">,
  ): Promise<Step> {
    if (plan.modelFailures >= MAX_MODEL_FAILURES) {
      return { next: "continue", plan: { ...plan, ended: "The model calls failed." } };
    }
    let { modelUsd, modelFailures } = plan;
    const step = await trainer.propose(plan.method, {
      ...cases,
      seed: run.seed,
      baseline: { promptName: run.promptName, text: run.baseText },
      async complete(feature, request): Promise<TrainerReply> {
        // The cap must fit before the call. After it, only what the call cost counts.
        const cap = featureRow(feature).maxCallUsd ?? 0;
        if (modelUsd + cap > MODEL_CAP_USD) {
          const message = `The model budget of ${MODEL_CAP_USD} USD is used.`;
          return { ok: false, reason: "budget", message, costUsd: 0 };
        }
        const reply = await deps.complete(run, feature, request).catch((err: unknown) => ({
          ok: false as const,
          reason: "failed" as const,
          message: `The model call failed (${kindOf(err)}).`,
          costUsd: cap,
        }));
        modelUsd += reply.costUsd;
        if (reply.ok) modelFailures = 0;
        else if (["failed", "refused", "cut_off"].includes(reply.reason)) modelFailures += 1;
        return reply;
      },
    });
    const next: Plan = { ...plan, method: step.state, modelUsd, modelFailures };
    if (step.next === "end") return { next: "continue", plan: { ...next, ended: step.reason } };
    if (step.next !== "candidate") return { next: step.next, plan: next };
    const { proposal } = step;
    if (proposal.kind !== trainer.kind) {
      throw new Error(`the method ${id} makes a ${trainer.kind}, not a ${proposal.kind}`);
    }
    return { next: "continue", plan: { ...next, proposals: [...plan.proposals, proposal] } };
  }
}

function noCandidate(plan: Plan, why: string): Extract<Step, { next: "done" }> {
  const message = `The run made no candidate. ${why}`.trim();
  return { next: "done", plan, draft: null, message };
}

/** The same, when the round could not learn from its cases: a budget was used, or a model failed. */
function notLearned(plan: Plan, why: string): Step {
  return { ...noCandidate(plan, why), unread: true };
}

function kindOf(err: unknown): string {
  return err instanceof Error ? err.constructor.name : typeof err;
}

import type { TextRequest } from "@/lib/contracts/models";
import { getLogger } from "@/lib/platform/logger";
import type { HarnessFeatureId } from "@/lib/readings/models/features";
import type { HarnessMethod } from "./methods";
import {
  candidatesOf,
  claimHarnessRun,
  dropScoringVersions,
  type HarnessDb,
  releaseHarnessRun,
  storeCandidate,
  updateHarnessRun,
} from "./queries";
import type { HarnessCandidateRow, HarnessRunRow, NewHarnessRunRow } from "./schema";
import type {
  HarnessTrainer,
  TrainerContext,
  TrainerEvaluation,
  TrainerReply,
  TrainerStep,
} from "./trainer";
import type { HarnessCase, HarnessMethodId, HarnessVariant, MethodProgress } from "./types";

/**
 * The pipeline of a harness run (ADR-0039), the same for each method: prepare the cases, train
 * each method, keep its candidate, score the candidates in arms. A job takes the run as far as it
 * can go in a short time, and saves after each step, so the next job goes on from there.
 */

export type HarnessRefusal = { ok: false; code: string; message: string };

/** The cases that the methods learn from and the ones that score them. */
export type HarnessCases = Record<"train" | "validation" | "test", HarnessCase[]>;

export type HarnessDeps = {
  db: HarnessDb;
  now: () => Date;
  methods: Readonly<Record<HarnessMethodId, HarnessMethod>>;
  /** The evaluator, the frozen cases and their split, or why the run cannot start. */
  prepare(run: HarnessRunRow): Promise<
    | {
        ok: true;
        change: Partial<
          Pick<
            NewHarnessRunRow,
            "evaluator" | "evalId" | "datasetId" | "split" | "methods" | "notes" | "promptRecorded"
          >
        >;
      }
    | HarnessRefusal
  >;
  loadCases(run: HarnessRunRow): Promise<HarnessCases>;
  /** Scores a variant during the training. The same cases and variant are scored one time. */
  evaluate(
    run: HarnessRunRow,
    cases: readonly HarnessCase[],
    variant: HarnessVariant,
  ): Promise<TrainerEvaluation>;
  complete(
    run: HarnessRunRow,
    feature: HarnessFeatureId,
    request: TextRequest,
  ): Promise<TrainerReply>;
  /** Starts the arms, and reads the ones that ended. `unreliable`: why no arm can be the winner. */
  scoreArms(
    run: HarnessRunRow,
    candidates: readonly HarnessCandidateRow[],
    cases: readonly HarnessCase[],
  ): Promise<{ ok: true; done: boolean; unreliable?: string } | HarnessRefusal>;
};

/** A job takes no more steps after this: the jobs of every project wait for it. */
const JOB_MS = 2 * 60_000;
/** A run that did not end in this time is stuck. */
const MAX_RUN_MS = 3 * 24 * 60 * 60_000;
/** No method trains for ever. */
export const MAX_STEPS = 500;
/** The failures in a row of one method: enough for a short failure of a vendor. */
export const MAX_ERRORS = 3;

const logger = getLogger("harness/run");

export type AdvanceResult = { status: string };

export async function advanceHarnessRun(
  projectId: string,
  runId: string,
  deps: HarnessDeps,
): Promise<AdvanceResult> {
  const startedAt = deps.now();
  const claimed = await claimHarnessRun(projectId, runId, startedAt, deps.db);
  if (!claimed) return { status: "not_open" };
  let run = claimed;
  const deadline = startedAt.getTime() + JOB_MS;
  try {
    if (startedAt.getTime() - run.createdAt.getTime() > MAX_RUN_MS) {
      run = await end(run, "failed", "timed_out", "The run did not end in three days.", deps);
    }
    if (run.status === "queued") run = await prepare(run, deps);
    if (run.status === "training") run = await train(run, deadline, deps);
    if (run.status === "scoring") run = await score(run, deps);
    return { status: run.status };
  } finally {
    await releaseHarnessRun(runId, deps.db);
  }
}

async function prepare(run: HarnessRunRow, deps: HarnessDeps): Promise<HarnessRunRow> {
  const ready = await deps.prepare(run);
  if (!ready.ok) return end(run, "refused", ready.code, ready.message, deps);
  return updateHarnessRun(run.id, { ...ready.change, status: "training" }, deps.db);
}

async function train(
  open: HarnessRunRow,
  deadline: number,
  deps: HarnessDeps,
): Promise<HarnessRunRow> {
  const cases = await deps.loadCases(open);
  let run = open;
  const save = async (method: HarnessMethodId, progress: MethodProgress) => {
    run = await updateHarnessRun(
      run.id,
      { progress: { ...run.progress, [method]: progress } },
      deps.db,
    );
  };
  for (const method of run.methods) await trainMethod(run, method, cases, deadline, save, deps);

  const phases = run.methods.map((method) => run.progress[method]?.phase);
  if (phases.some((phase) => phase !== "done" && phase !== "failed")) return run;
  if (phases.every((phase) => phase === "failed")) {
    const why = run.methods.map((method) => `${method}: ${run.progress[method]?.message}`);
    return end(run, "failed", "training_failed", why.join(" "), deps);
  }
  if ((await candidatesOf(run.id, deps.db)).length === 0) {
    const why = run.methods.flatMap((method) => {
      const message = run.progress[method]?.message;
      return message ? [`${method}: ${message}`] : [];
    });
    const message = "No method found something better than the prompt that the agent has.";
    return end(run, "completed", "no_candidate", [message, ...why].join(" "), deps);
  }
  return updateHarnessRun(run.id, { status: "scoring" }, deps.db);
}

/** Steps one method until it ends, waits for an evaluation, or the job has no more time. */
async function trainMethod(
  run: HarnessRunRow,
  id: HarnessMethodId,
  cases: HarnessCases,
  deadline: number,
  save: (method: HarnessMethodId, progress: MethodProgress) => Promise<void>,
  deps: HarnessDeps,
): Promise<void> {
  let progress: MethodProgress = run.progress[id] ?? { phase: "training", steps: 0 };
  if (progress.phase !== "training") return;
  try {
    const trainer = trainerOf(id, deps);
    const context = contextOf(run, cases, deps);
    if (progress.state === undefined) {
      progress = { ...progress, state: (await trainer.setup(context)) ?? null, errors: 0 };
      await save(id, progress);
    }
    for (;;) {
      if (deps.now().getTime() > deadline) return;
      const over = progress.steps >= MAX_STEPS;
      const step: TrainerStep<unknown> = over
        ? { state: progress.state, next: "finalize" }
        : await trainer.step(progress.state, context);
      if (step.next === "finalize") {
        const draft = await trainer.finalize(step.state, context);
        if (draft && draft.kind !== trainer.kind) {
          throw new Error(`the method ${id} makes a ${trainer.kind}, not a ${draft.kind}`);
        }
        const candidate = draft ? await storeCandidate(run, id, draft, deps.db) : null;
        const done = { phase: "done" as const, steps: progress.steps, state: step.state };
        await save(id, !candidate && step.reason ? { ...done, message: step.reason } : done);
        return;
      }
      // A step that waits runs again: it is not one more step.
      const steps = progress.steps + (step.next === "wait" ? 0 : 1);
      progress = { phase: "training", steps, state: step.state };
      await save(id, progress);
      if (step.next === "wait") return;
    }
  } catch (err) {
    const errors = (progress.errors ?? 0) + 1;
    logger.error(
      { err, project_id: run.projectId, run_id: run.id, method: id, errors },
      "harness training step failed",
    );
    // Only the kind: the text of an error can quote a trace.
    const kind = err instanceof Error ? err.constructor.name : typeof err;
    await save(
      id,
      errors < MAX_ERRORS
        ? { ...progress, errors }
        : {
            ...progress,
            errors,
            phase: "failed",
            message: `The training failed ${errors} times (${kind}).`,
          },
    );
  }
}

function trainerOf(id: HarnessMethodId, deps: HarnessDeps): HarnessTrainer {
  const trainer = deps.methods[id].trainer?.();
  if (!trainer) throw new Error(`the method ${id} has no trainer`);
  return trainer;
}

/** What a method sees. The test cases are not in it. */
function contextOf(
  run: HarnessRunRow,
  { train, validation }: HarnessCases,
  deps: HarnessDeps,
): TrainerContext {
  const own = new Set([...train, ...validation].map(({ id }) => id));
  return {
    runId: run.id,
    projectId: run.projectId,
    seed: run.seed,
    baseline: { promptName: run.promptName, text: run.baseText },
    train,
    validation,
    async evaluate(cases, variant) {
      if (cases.length === 0) throw new Error("an evaluation needs a case");
      if (cases.some(({ id }) => !own.has(id))) {
        throw new Error("a method scores only its train and validation cases");
      }
      return deps.evaluate(run, cases, variant);
    },
    complete: (feature, request) => deps.complete(run, feature, request),
  };
}

async function score(run: HarnessRunRow, deps: HarnessDeps): Promise<HarnessRunRow> {
  const { test } = await deps.loadCases(run);
  const arms = await deps.scoreArms(run, await candidatesOf(run.id, deps.db), test);
  if (!arms.ok) return end(run, "refused", arms.code, arms.message, deps);
  if (!arms.done) return run;
  const { unreliable } = arms;
  return end(run, "completed", unreliable ? "unreliable" : null, unreliable ?? null, deps);
}

async function end(
  run: HarnessRunRow,
  status: "completed" | "refused" | "failed",
  outcomeCode: string | null,
  outcomeMessage: string | null,
  deps: HarnessDeps,
): Promise<HarnessRunRow> {
  await dropScoringVersions(run, { runEnds: true }, deps.db);
  logger.info(
    { project_id: run.projectId, run_id: run.id, status, outcome: outcomeCode },
    "harness run ended",
  );
  return updateHarnessRun(
    run.id,
    { status, outcomeCode, outcomeMessage, finishedAt: deps.now() },
    deps.db,
  );
}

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
  updateHarnessRun,
} from "./queries";
import { markRead } from "./rounds";
import type { HarnessCandidateRow, HarnessRunRow, NewHarnessRunRow } from "./schema";
import { trainMethod } from "./train";
import type { TrainerEvaluation, TrainerReply } from "./trainer";
import type { HarnessCase, HarnessMethodId, HarnessVariant, MethodProgress } from "./types";
import { UNTESTED } from "./untested";

/**
 * The pipeline of a harness run (ADR-0039), the same for each method: prepare the cases, train the
 * method of the part that a person chose, keep its candidate, score it beside the baseline. A job takes the run as far as it
 * can go in a short time, and saves after each step, so the next job goes on from there. A
 * measurement (`measure.ts`) is a run that trains nothing: it goes from its cases to its scores.
 */

export type HarnessRefusal = { ok: false; code: string; message: string };

/**
 * The cases that the method learns from, the ones that score its candidate, and the saved hard cases
 * that the candidate must still pass.
 */
export type HarnessCases = Record<"train" | "validation" | "test" | "saved", HarnessCase[]>;

export type ScoringOptions = { again?: boolean };

export type HarnessDeps = {
  db: HarnessDb;
  now: () => Date;
  methods: Readonly<Record<HarnessMethodId, HarnessMethod>>;
  /** The evaluator, the frozen cases, their split and the prompt, or why the run cannot start. */
  prepare(run: HarnessRunRow): Promise<
    | {
        ok: true;
        change: Partial<
          Pick<
            NewHarnessRunRow,
            | "evaluator"
            | "evalId"
            | "rules"
            | "datasetId"
            | "split"
            | "baseText"
            | "notes"
            | "promptRecorded"
          >
        >;
      }
    | HarnessRefusal
  >;
  loadCases(run: HarnessRunRow): Promise<HarnessCases>;
  /** Scores the recorded answers of the cases, each one time, with no agent run. */
  scoreRecorded(run: HarnessRunRow, cases: readonly HarnessCase[]): Promise<TrainerEvaluation>;
  /**
   * Scores a candidate during the training. The same cases and variant are scored one time. `again`
   * asks for a second try, which is scored one time too.
   */
  evaluate(
    run: HarnessRunRow,
    cases: readonly HarnessCase[],
    variant: HarnessVariant,
    options?: ScoringOptions,
  ): Promise<TrainerEvaluation>;
  complete(
    run: HarnessRunRow,
    feature: HarnessFeatureId,
    request: TextRequest,
  ): Promise<TrainerReply>;
  /** The same for the four versions of a measurement. */
  scoreVersions(
    run: HarnessRunRow,
    cases: readonly HarnessCase[],
  ): Promise<ArmsResult | HarnessRefusal>;
  /** Starts both arms, and reads the ones that ended. `unreliable`: why no arm can be the winner. */
  scoreArms(
    run: HarnessRunRow,
    candidate: HarnessCandidateRow,
    cases: readonly HarnessCase[],
  ): Promise<ArmsResult | HarnessRefusal>;
};

export type ArmsResult = {
  ok: true;
  done: boolean;
  unreliable?: string;
  /** Why the test could not tell if the candidate helps. */
  untested?: string;
};

/** A job takes no more steps after this: the jobs of every project wait for it. */
const JOB_MS = 2 * 60_000;
/** A run that did not end in this time is stuck. */
const MAX_RUN_MS = 3 * 24 * 60 * 60_000;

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
  const trains = run.kind === "training";
  if (trains && run.methods.length === 0) {
    const message = "This run started before a person chose its part. Start a new run.";
    return end(run, "refused", "no_part", message, deps);
  }
  const ready = await deps.prepare(run);
  if (!ready.ok) return end(run, "refused", ready.code, ready.message, deps);
  return updateHarnessRun(
    run.id,
    { ...ready.change, status: trains ? "training" : "scoring" },
    deps.db,
  );
}

async function train(
  open: HarnessRunRow,
  deadline: number,
  deps: HarnessDeps,
): Promise<HarnessRunRow> {
  const cases = await deps.loadCases(open);
  const [method] = open.methods;
  if (!method) throw new Error("the harness run has no method");
  let run = open;
  const save = async (progress: MethodProgress) => {
    run = await updateHarnessRun(run.id, { progress: { [method]: progress } }, deps.db);
  };
  await trainMethod(run, method, cases, deadline, save, deps);

  const { phase, message = "", unread, untested } = run.progress[method] ?? {};
  if (phase === "failed") return end(run, "failed", "training_failed", message, deps);
  if (phase !== "done") return run;
  // Its cases stay unread: a run with the project's own agent can learn from them.
  if (untested) return end(run, "completed", UNTESTED, message, deps, false);
  if ((await candidatesOf(run.id, deps.db)).length === 0) {
    return end(run, "completed", "no_candidate", message, deps, !unread);
  }
  return updateHarnessRun(run.id, { status: "scoring" }, deps.db);
}

async function score(run: HarnessRunRow, deps: HarnessDeps): Promise<HarnessRunRow> {
  const { test } = await deps.loadCases(run);
  const arms = await (run.kind === "measurement"
    ? deps.scoreVersions(run, test)
    : scoreCandidate(run, test, deps));
  if (!arms.ok) return end(run, "refused", arms.code, arms.message, deps);
  if (!arms.done) return run;
  const { unreliable, untested } = arms;
  if (!unreliable && untested) return end(run, "completed", UNTESTED, untested, deps, false);
  return end(run, "completed", unreliable ? "unreliable" : null, unreliable ?? null, deps);
}

async function scoreCandidate(run: HarnessRunRow, test: readonly HarnessCase[], deps: HarnessDeps) {
  const [candidate] = await candidatesOf(run.id, deps.db);
  if (!candidate) throw new Error("the harness run has no candidate");
  return deps.scoreArms(run, candidate, test);
}

async function end(
  run: HarnessRunRow,
  status: "completed" | "refused" | "failed",
  outcomeCode: string | null,
  outcomeMessage: string | null,
  deps: HarnessDeps,
  /** The round used its cases, so the next one starts after them. */
  isRead = status === "completed",
): Promise<HarnessRunRow> {
  await dropScoringVersions(run, { runEnds: true }, deps.db);
  logger.info(
    { project_id: run.projectId, run_id: run.id, status, outcome: outcomeCode },
    "harness run ended",
  );
  const finishedAt = deps.now();
  return deps.db.transaction(async (transaction) => {
    const tx = transaction as unknown as HarnessDb;
    // Together: a run that ended and did not move the point would give its cases to the next one.
    if (isRead && run.kind === "training") await markRead(run, finishedAt, tx);
    return updateHarnessRun(run.id, { status, outcomeCode, outcomeMessage, finishedAt }, tx);
  });
}

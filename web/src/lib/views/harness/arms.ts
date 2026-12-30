import { eq } from "drizzle-orm";
import { isFaithful } from "@/lib/views/eval-gate/score";
import { checkSandboxBudget, type SandboxBudget } from "./budget";
import { costChangeOf, costWarning } from "./cost-change";
import type { HarnessEvaluator } from "./evaluator";
import { lookAfter, nextLook, testOrder } from "./plan";
import {
  armResultsOf,
  candidateTexts,
  dropScoringVersions,
  type HarnessDb,
  nameOf,
  updateHarnessRun,
} from "./queries";
import type { ArmsResult, HarnessRefusal } from "./run";
import {
  type HarnessArmResultRow,
  type HarnessCandidateRow,
  type HarnessRunRow,
  harnessArmResults,
} from "./schema";
import { BASELINE } from "./trainer";
import type { ArmName, HarnessCase, HarnessVariant, StandInFacts } from "./types";
import { whyArmsUntested } from "./untested";

/**
 * The two arms of a run: the baseline, which is the live prompt with the live playbook, and the
 * candidate in its part of it, on the same test cases with the same scorers. The first call checks the
 * budget of the whole test and starts both on the first look. When both ended a look and the result is
 * not clear (`lookAfter`), they go on with more cases, up to all of them.
 */

export type ArmsDeps = SandboxBudget & { db: HarnessDb; evaluator: HarnessEvaluator };

/** The sandbox runs that both arms start on this many cases. */
export function armRuns(evaluator: HarnessEvaluator, cases: number): number {
  return 2 * evaluator.sandboxRuns(cases);
}

export async function scoreArms(
  run: HarnessRunRow,
  candidate: HarnessCandidateRow,
  cases: readonly HarnessCase[],
  deps: ArmsDeps,
): Promise<ArmsResult | HarnessRefusal> {
  const { db, evaluator } = deps;
  const inOrder = testOrder(cases, run.seed);
  let rows = await armResultsOf(run.id, db);
  if (rows.length === 0) {
    const needed = armRuns(evaluator, cases.length);
    const budget = await checkSandboxBudget(run, "The arms of the run need", needed, deps);
    if (!budget.ok) return budget;
    rows = await insertArms(run, candidate, nextLook(0, cases.length) ?? 0, deps);
  }
  let results: HarnessArmResultRow[];
  for (;;) {
    results = [];
    for (const row of rows) {
      results.push(
        row.status === "pending" ? await advanceArm(run, row, candidate, inOrder, deps) : row,
      );
    }
    if (results.some(({ status }) => status === "pending")) return { ok: true, done: false };
    const tested = Math.max(...results.map((row) => row.cases));
    const next = results.every(({ status }) => status === "completed")
      ? lookAfter(results, tested, cases.length)
      : null;
    if (next === null) break;
    rows = await openLook(run.id, next, db);
  }
  if (results.some(({ status }) => status === "completed")) {
    await keepCostChange(run, results, db);
    if (evaluator.kind !== "stand-in") return { ok: true, done: true };
    const unreliable = await shareFidelity(results, db);
    if (unreliable) return { ok: true, done: true, unreliable };
    const untested = whyArmsUntested(results);
    return { ok: true, done: true, ...(untested ? { untested } : {}) };
  }
  const message = results.find((row) => row.message)?.message ?? "No arm could be scored.";
  return { ok: false, code: "no_result", message };
}

/** Both arms go on with more cases. What an arm ran stays in its `ref`, and is not run again. */
async function openLook(runId: string, cases: number, db: HarnessDb) {
  await db
    .update(harnessArmResults)
    .set({ ...NO_NUMBERS, status: "pending", cases, finishedAt: null })
    .where(eq(harnessArmResults.runId, runId));
  return armResultsOf(runId, db);
}

/** An arm that stops in a later look has no result, and not the one of the look before. */
const NO_NUMBERS = {
  passed: null,
  failed: null,
  invalid: null,
  passRate: null,
  caseResults: null,
  costUsd: null,
  latencyMs: null,
  inputTokens: null,
  outputTokens: null,
  standIn: null,
};

/** Keeps what the candidate changes in the cost of an answer. Much more is a warning on the run. */
async function keepCostChange(
  run: HarnessRunRow,
  results: readonly HarnessArmResultRow[],
  db: HarnessDb,
): Promise<void> {
  const [before, after] = [
    results.find(({ arm }) => arm === "baseline"),
    results.find(({ arm }) => arm !== "baseline"),
  ];
  if (!before || !after) return;
  const costChange = costChangeOf(before, after);
  if (costChange === null) return;
  await db.update(harnessArmResults).set({ costChange }).where(eq(harnessArmResults.id, after.id));
  const warning = costWarning(costChange);
  if (warning && !run.notes.includes(warning)) {
    await updateHarnessRun(run.id, { notes: [...run.notes, warning] }, db);
  }
}

/**
 * Puts the fidelity of the baseline on each arm, because it says how far all their scores can be
 * trusted. Returns why they cannot be, by the rule of the eval gate (`MIN_REPLAY_FIDELITY`).
 */
async function shareFidelity(
  results: readonly HarnessArmResultRow[],
  db: HarnessDb,
): Promise<string | null> {
  const baseline = results.find(({ arm }) => arm === "baseline")?.standIn;
  const fidelity = baseline?.fidelity ?? null;
  for (const { id, standIn } of results) {
    if (!standIn) continue;
    await db
      .update(harnessArmResults)
      .set({ standIn: { ...standIn, fidelity } })
      .where(eq(harnessArmResults.id, id));
  }
  if (fidelity && isFaithful(fidelity)) return null;
  const older = baseline?.olderTraces
    ? ` ${baseline.olderTraces} of these traces are older than the live prompt or playbook, and the agent can act in another way since: try again when there are newer traces.`
    : "";
  return `${whyUnreliable(baseline)} and the run names no winner.${older}`;
}

/** Why the scores of the stand-in agent say nothing: it did not act as the traces of the live agent. */
export function whyUnreliable(live: StandInFacts | null | undefined): string {
  const fidelity = live?.fidelity;
  const why = fidelity?.total
    ? `With the prompt as it is, the stand-in agent did what the traces show in only ${fidelity.matched} of ${fidelity.total} cases`
    : "The stand-in agent could not run the cases with the prompt as it is";
  return `${why}, so the scores are not reliable`;
}

/** All rows in one statement, so a job that repeats finds each arm or none. */
async function insertArms(
  run: HarnessRunRow,
  candidate: HarnessCandidateRow,
  cases: number,
  { db, evaluator }: ArmsDeps,
): Promise<HarnessArmResultRow[]> {
  const arms: ArmName[] = ["baseline", candidate.kind];
  const candidateVariant = await variantOf(candidate, db);
  const keys = await Promise.all(
    arms.map((arm) => evaluator.scoreKey(arm === "baseline" ? BASELINE : candidateVariant)),
  );
  return db
    .insert(harnessArmResults)
    .values(
      arms.map((arm, index) => ({
        scoreKey: keys[index],
        projectId: run.projectId,
        runId: run.id,
        arm,
        promptCandidateId: arm === "prompt" ? candidate.id : null,
        playbookCandidateId: arm === "playbook" ? candidate.id : null,
        evaluator: evaluator.kind,
        cases,
      })),
    )
    .returning();
}

async function advanceArm(
  run: HarnessRunRow,
  row: HarnessArmResultRow,
  candidate: HarnessCandidateRow,
  cases: readonly HarnessCase[],
  { db, evaluator }: ArmsDeps,
): Promise<HarnessArmResultRow> {
  const result = await evaluator.evaluate({
    name: `Harness arm ${row.arm}: ${nameOf(run)}`,
    cases: cases.slice(0, row.cases),
    variant: row.arm === "baseline" ? BASELINE : await variantOf(candidate, db),
    ref: row.ref,
    save: async (ref) => {
      await db.update(harnessArmResults).set({ ref }).where(eq(harnessArmResults.id, row.id));
    },
  });
  let change: Partial<HarnessArmResultRow>;
  if (result.status === "pending") change = { ref: result.ref };
  else if (result.status === "completed") {
    const { cases: scored, ...numbers } = result.score;
    change = {
      ...numbers,
      caseResults: scored.map(({ caseId, result: one }) => ({ caseId, result: one })),
      ...(result.ref ? { ref: result.ref } : {}),
      status: "completed",
      finishedAt: new Date(),
    };
  } else change = { ...result, finishedAt: new Date() };
  const [saved] = await db
    .update(harnessArmResults)
    .set(change)
    .where(eq(harnessArmResults.id, row.id))
    .returning();
  if (!saved) throw new Error("the arm result row is missing");
  if (saved.status !== "pending") await dropScoringVersions(run, { runEnds: false }, db);
  return saved;
}

export async function variantOf(
  candidate: HarnessCandidateRow,
  db: HarnessDb,
): Promise<HarnessVariant> {
  if (candidate.kind === "playbook") return { prompt: null, playbook: candidate.playbook };
  const text = (await candidateTexts([candidate], db)).get(candidate.id);
  if (text === undefined) throw new Error("the version of the candidate is missing");
  return { prompt: { text }, playbook: null };
}

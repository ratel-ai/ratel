import { eq } from "drizzle-orm";
import { getPromptVersion } from "@/lib/catalog/agent-config/queries";
import { checkSandboxBudget, type SandboxBudget } from "./budget";
import type { HarnessEvaluator } from "./evaluator";
import { armResultsOf, dropScoringVersions, type HarnessDb } from "./queries";
import type { HarnessRefusal } from "./run";
import {
  type HarnessArmResultRow,
  type HarnessCandidateRow,
  type HarnessRunRow,
  harnessArmResults,
} from "./schema";
import type { ArmName, CandidateKind, HarnessCase, HarnessVariant } from "./types";

/**
 * The arms of a run: the baseline and each candidate, on the same test cases with the same scorers.
 * The first call checks the budget for all arms together and starts them. A later call reads the
 * ones that ended.
 */

export type ArmsDeps = SandboxBudget & { db: HarnessDb; evaluator: HarnessEvaluator };

/** The arms that these kinds of candidate make. An arm with no candidate is left out. */
export function armsOf(kinds: readonly CandidateKind[]): ArmName[] {
  const [prompt, playbook] = [kinds.includes("prompt"), kinds.includes("playbook")];
  return [
    "baseline",
    ...(prompt ? (["prompt"] as const) : []),
    ...(playbook ? (["playbook"] as const) : []),
    ...(prompt && playbook ? (["both"] as const) : []),
  ];
}

export async function scoreArms(
  run: HarnessRunRow,
  candidates: readonly HarnessCandidateRow[],
  cases: readonly HarnessCase[],
  deps: ArmsDeps,
): Promise<{ ok: true; done: boolean } | HarnessRefusal> {
  const { db, evaluator } = deps;
  let rows = await armResultsOf(run.id, db);
  if (rows.length === 0) {
    const arms = armsOf(candidates.map(({ kind }) => kind));
    const needed = arms.length * evaluator.sandboxRuns(cases.length);
    const budget = await checkSandboxBudget(run, "The arms of the run need", needed, deps);
    if (!budget.ok) return budget;
    rows = await insertArms(run, arms, candidates, cases.length, deps);
  }
  const results: HarnessArmResultRow[] = [];
  for (const row of rows) {
    results.push(
      row.status === "pending" ? await advanceArm(run, row, candidates, cases, deps) : row,
    );
  }
  if (results.some(({ status }) => status === "pending")) return { ok: true, done: false };
  if (results.some(({ status }) => status === "completed")) return { ok: true, done: true };
  const message = results.find((row) => row.message)?.message ?? "No arm could be scored.";
  return { ok: false, code: "no_result", message };
}

/** All rows in one statement, so a job that repeats finds each arm or none. */
async function insertArms(
  run: HarnessRunRow,
  arms: readonly ArmName[],
  candidates: readonly HarnessCandidateRow[],
  cases: number,
  { db, evaluator }: ArmsDeps,
): Promise<HarnessArmResultRow[]> {
  const idOf = (kind: CandidateKind) => candidates.find((one) => one.kind === kind)?.id ?? null;
  return db
    .insert(harnessArmResults)
    .values(
      arms.map((arm) => ({
        projectId: run.projectId,
        runId: run.id,
        arm,
        promptCandidateId: arm === "prompt" || arm === "both" ? idOf("prompt") : null,
        playbookCandidateId: arm === "playbook" || arm === "both" ? idOf("playbook") : null,
        evaluator: evaluator.kind,
        cases,
      })),
    )
    .returning();
}

async function advanceArm(
  run: HarnessRunRow,
  row: HarnessArmResultRow,
  candidates: readonly HarnessCandidateRow[],
  cases: readonly HarnessCase[],
  { db, evaluator }: ArmsDeps,
): Promise<HarnessArmResultRow> {
  const result = await evaluator.evaluate({
    name: `Harness arm ${row.arm}: ${run.promptName}`,
    cases,
    variant: await variantOf(run, row, candidates, db),
    ref: row.ref,
  });
  let change: Partial<HarnessArmResultRow>;
  if (result.status === "pending") change = { ref: result.ref };
  else if (result.status === "completed") {
    const { cases: _, ...numbers } = result.score;
    change = { ...numbers, status: "completed", finishedAt: new Date() };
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

async function variantOf(
  run: HarnessRunRow,
  { promptCandidateId, playbookCandidateId }: HarnessArmResultRow,
  candidates: readonly HarnessCandidateRow[],
  db: HarnessDb,
): Promise<HarnessVariant> {
  const of = (id: string | null) => candidates.find((one) => id !== null && one.id === id);
  const versionId = of(promptCandidateId)?.promptVersionId;
  const version = versionId ? await getPromptVersion(run.projectId, versionId, db) : null;
  if (promptCandidateId && !version) throw new Error("the version of the candidate is missing");
  return {
    prompt: version ? { text: version.text } : null,
    playbook: of(playbookCandidateId)?.playbook ?? null,
  };
}

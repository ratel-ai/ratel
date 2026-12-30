import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { armRuns } from "./arms";
import { checkSandboxBudget, type SandboxBudget } from "./budget";
import type { HarnessEvaluator } from "./evaluator";
import { variantText } from "./playbook";
import { dropScoringVersions, type HarnessDb, nameOf } from "./queries";
import type { ScoringOptions } from "./run";
import { type HarnessEvaluationRow, type HarnessRunRow, harnessEvaluations } from "./schema";
import type { TrainerEvaluation } from "./trainer";
import type { HarnessCase, HarnessVariant } from "./types";

/**
 * The scorings of the candidates while a run trains (`train.ts`), and of the versions of a measurement (`measure.ts`), with the evaluator of the arms. The same cases and text are scored one time in a run.
 */

export type BatchDeps = SandboxBudget & {
  db: HarnessDb;
  evaluator: HarnessEvaluator;
};

export async function scoreBatch(
  run: HarnessRunRow,
  cases: readonly HarnessCase[],
  variant: HarnessVariant,
  deps: BatchDeps,
  { again = false }: ScoringOptions = {},
): Promise<TrainerEvaluation> {
  const { db, evaluator } = deps;
  const key = keyOf(cases, variantText(run, variant), again);
  let row = await find(run.id, key, db);
  if (!row) {
    const budget = await checkSandboxBudget(
      run,
      "This scoring, the open ones and the arms of the run need",
      evaluator.sandboxRuns(cases.length) + (await heldRuns(run, deps)),
      deps,
    );
    // Not kept: the limit starts again each day.
    if (!budget.ok) return { status: "refused", message: budget.message };
    [row] = await db
      .insert(harnessEvaluations)
      .values({
        projectId: run.projectId,
        runId: run.id,
        key,
        evaluator: evaluator.kind,
        cases: cases.length,
      })
      .returning();
    if (!row) throw new Error("the harness evaluation row is missing");
  }
  if (row.status !== "pending") return answerOf(row);
  const name = `Harness ${run.kind} ${key.slice(0, 12)}: ${nameOf(run)}`;
  const { id } = row;
  const result = await evaluator.evaluate({
    name,
    cases,
    variant,
    ref: row.ref,
    save: async (ref) => {
      await db.update(harnessEvaluations).set({ ref }).where(eq(harnessEvaluations.id, id));
    },
  });
  const change =
    result.status === "pending"
      ? { ref: result.ref }
      : // The score has the cases, so the ref of the stand-in agent does not stay.
        { ...result, ...("ref" in result ? { ref: null } : {}), finishedAt: new Date() };
  const [saved] = await db
    .update(harnessEvaluations)
    .set(change)
    .where(eq(harnessEvaluations.id, id))
    .returning();
  if (!saved) throw new Error("the harness evaluation row is missing");
  if (saved.status !== "pending") await dropScoringVersions(run, { runEnds: false }, db);
  return answerOf(saved);
}

function answerOf({ status, score, message }: HarnessEvaluationRow): TrainerEvaluation {
  if (status === "pending") return { status };
  if (status === "completed" && score) return { status: "scored", score };
  return { status: "refused", message: message ?? "The scoring failed." };
}

/**
 * The runs that the arms will need, and the runs of the open scorings. Some of those started and
 * count today already: the sum is never too low.
 */
async function heldRuns(run: HarnessRunRow, { db, evaluator }: BatchDeps): Promise<number> {
  const open = await db
    .select({ cases: harnessEvaluations.cases })
    .from(harnessEvaluations)
    .where(and(eq(harnessEvaluations.runId, run.id), eq(harnessEvaluations.status, "pending")));
  // A measurement has no arms, and it checked the budget of all its versions at its start.
  if (run.kind === "measurement") return 0;
  const arms = armRuns(evaluator, run.split?.test.length ?? 0);
  return open.reduce((sum, one) => sum + evaluator.sandboxRuns(one.cases), arms);
}

async function find(
  runId: string,
  key: string,
  db: HarnessDb,
): Promise<HarnessEvaluationRow | undefined> {
  const [row] = await db
    .select()
    .from(harnessEvaluations)
    .where(and(eq(harnessEvaluations.runId, runId), eq(harnessEvaluations.key, key)));
  return row;
}

function keyOf(cases: readonly HarnessCase[], text: string, again: boolean): string {
  const ids = cases.map(({ id }) => id).sort();
  return createHash("sha256")
    .update(JSON.stringify([ids, text, ...(again ? ["again"] : [])]))
    .digest("hex");
}

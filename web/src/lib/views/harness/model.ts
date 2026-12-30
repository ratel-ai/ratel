import { eq, sql } from "drizzle-orm";
import type { TextModel, TextRequest } from "@/lib/contracts/models";
import { featureRow, type HarnessFeatureId } from "@/lib/readings/models/features";
import { budgetCostFor } from "@/lib/readings/models/prices";
import { lockOrganizationSpend, organizationModelSpendSince } from "@/lib/views/eval-gate/store";
import { monthBudget } from "./month-budget";
import type { HarnessDb } from "./queries";
import { type HarnessRunRow, harnessRuns } from "./schema";
import type { TrainerReply } from "./trainer";

/**
 * One model call of a method (ADR-0039). Two limits hold before the call: the cost cap of its
 * feature (`maxCallUsd` in `readings/models/features.ts`), and the organization's one daily model
 * budget, which the fix drafts and the evals share. The cap is held while the call runs, and the
 * run keeps what the call used.
 */

export type HarnessModelDeps = {
  db: HarnessDb;
  /** Null: the deployment has no model for this feature. */
  model: (feature: HarnessFeatureId) => TextModel | null;
  dailyBudgetUsd: number;
  now: () => Date;
};

const DAY_MS = 24 * 60 * 60_000;
/** The tokens that a vendor adds around a request. */
const OVERHEAD_TOKENS = 1_024;

export async function completeWithinBudget(
  run: Pick<HarnessRunRow, "id" | "projectId">,
  feature: HarnessFeatureId,
  request: TextRequest,
  deps: HarnessModelDeps,
): Promise<TrainerReply> {
  const model = deps.model(feature);
  if (!model) return refused("no_model", `There is no model for ${feature}.`);
  const cap = featureRow(feature).maxCallUsd ?? 0;
  // A token is at least one byte, so this is the most that the call can cost.
  const sent = request.system + request.user + JSON.stringify(request.schema ?? {});
  const worst = budgetCostFor(model.model, {
    inputTokens: Buffer.byteLength(sent, "utf8") + OVERHEAD_TOKENS,
    outputTokens: request.maxTokens,
  });
  if (worst > cap) {
    return refused("over_cap", `The call could cost more than its cap of ${cap} USD.`);
  }
  if (!(await holdModelSpend(run, worst, deps))) {
    return refused(
      "budget",
      `The daily model budget of ${deps.dailyBudgetUsd} USD, or the monthly limit of Harness, is used.`,
    );
  }
  // A call that throws may be charged, so what it held stays.
  const reply = await model.complete({ ...request, maxRetries: 0 });
  const costUsd = budgetCostFor(model.model, reply.usage);
  await addModelSpend(run.id, costUsd - worst, deps);
  if (reply.stop === "refused") {
    return refused("refused", "The model refused the request.", costUsd);
  }
  if (reply.stop === "cut_off") {
    return refused("cut_off", "The answer was longer than the output limit.", costUsd);
  }
  return { ok: true, text: reply.text, costUsd };
}

export type ModelSpendDeps = Pick<HarnessModelDeps, "db" | "now" | "dailyBudgetUsd">;

/**
 * Holds money in the daily budget of the organization and in the monthly limit of the project. False:
 * it does not fit in one of them.
 */
export async function holdModelSpend(
  run: Pick<HarnessRunRow, "id" | "projectId">,
  usd: number,
  deps: ModelSpendDeps,
): Promise<boolean> {
  return deps.db.transaction(async (transaction) => {
    const tx = transaction as unknown as HarnessDb;
    if (!(await lockOrganizationSpend(run.projectId, tx))) return false;
    const since = new Date(deps.now().getTime() - DAY_MS);
    const spent = await organizationModelSpendSince(run.projectId, since, tx);
    if (spent + usd > deps.dailyBudgetUsd) return false;
    const { leftUsd } = await monthBudget(run.projectId, deps.now(), tx);
    if (usd > leftUsd) return false;
    await addModelSpend(run.id, usd, { ...deps, db: tx });
    return true;
  });
}

/** Adds to what the run used. Below 0, it gives back what a hold did not use. */
export async function addModelSpend(
  runId: string,
  usd: number,
  { db, now }: Pick<HarnessModelDeps, "db" | "now">,
): Promise<void> {
  await db
    .update(harnessRuns)
    .set({ spendUsd: sql`greatest(0, ${harnessRuns.spendUsd} + ${usd})`, lastSpendAt: now() })
    .where(eq(harnessRuns.id, runId));
}

function refused(
  reason: Extract<TrainerReply, { ok: false }>["reason"],
  message: string,
  costUsd = 0,
) {
  return { ok: false as const, reason, message, costUsd };
}

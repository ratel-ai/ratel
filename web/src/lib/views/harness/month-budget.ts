import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { HarnessTrainingPort } from "@/lib/contracts/harness-training";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import { fmtCost } from "@/lib/platform/format";
import { MAX_AGENT_ANSWERS, MODEL_CAP_USD } from "./plan";
import type { HarnessDb } from "./queries";
import {
  harnessArmResults,
  harnessEvaluations,
  harnessLiveSpend,
  harnessRuns,
  harnessSettings,
} from "./schema";
import { MAX_NEW_CASES } from "./split";
import { DEFAULT_MONTHLY_LIMIT_USD } from "./thresholds";
import type { CandidateKind } from "./types";

/**
 * The monthly limit of a project (ADR-0039, decision 18): what the live scoring and the rounds of a
 * UTC calendar month cost together. It is asked before a round starts, with the most that the round
 * can cost, and again before each model call that Ratel makes for it. The daily limits stay.
 */

export type MonthBudget = {
  limitUsd: number;
  scoringUsd: number;
  trainingUsd: number;
  /** Never below 0. */
  leftUsd: number;
};

export function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** The answers of the project's own agent in a sandbox, which `spend_usd` does not have. */
function sandboxUsd(runId: typeof harnessRuns.id) {
  return sql`(
    select coalesce(sum(${harnessArmResults.costUsd} * ${harnessArmResults.cases}), 0)
    from ${harnessArmResults}
    where ${harnessArmResults.runId} = ${runId} and ${harnessArmResults.evaluator} = 'sandbox'
  ) + (
    select coalesce(sum((${harnessEvaluations.score} ->> 'costUsd')::float8 * ${harnessEvaluations.cases}), 0)
    from ${harnessEvaluations}
    where ${harnessEvaluations.runId} = ${runId} and ${harnessEvaluations.evaluator} = 'sandbox'
  )`;
}

/** What a run cost until now: its model calls, and the answers of a sandbox that say their cost. */
export const RUN_COST = sql<number>`(${harnessRuns.spendUsd} + ${sandboxUsd(harnessRuns.id)})::float8`;

/** A run that goes on over the end of a month counts whole in both: the sum is never too low. */
export async function monthBudget(
  projectId: string,
  now: Date,
  db: Pick<HarnessDb, "select">,
): Promise<MonthBudget> {
  const from = monthStart(now);
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const dayOf = (date: Date) => date.toISOString().slice(0, 10);
  const [settings] = await db
    .select({ limitUsd: harnessSettings.monthlyLimitUsd })
    .from(harnessSettings)
    .where(eq(harnessSettings.projectId, projectId));
  const [scoring] = await db
    .select({ usd: sql<number>`coalesce(sum(${harnessLiveSpend.usd}), 0)::float8` })
    .from(harnessLiveSpend)
    .where(
      and(
        eq(harnessLiveSpend.projectId, projectId),
        gte(harnessLiveSpend.day, dayOf(from)),
        lt(harnessLiveSpend.day, dayOf(next)),
      ),
    );
  const [training] = await db
    .select({ usd: sql<number>`coalesce(sum(${RUN_COST}), 0)::float8` })
    .from(harnessRuns)
    .where(
      and(
        eq(harnessRuns.projectId, projectId),
        sql`greatest(${harnessRuns.createdAt}, ${harnessRuns.lastSpendAt}, ${harnessRuns.finishedAt}) >= ${from.toISOString()}::timestamptz`,
      ),
    );
  const limitUsd = settings?.limitUsd ?? DEFAULT_MONTHLY_LIMIT_USD;
  const scoringUsd = Number(scoring?.usd ?? 0);
  const trainingUsd = Number(training?.usd ?? 0);
  return {
    limitUsd,
    scoringUsd,
    trainingUsd,
    leftUsd: Math.max(0, limitUsd - scoringUsd - trainingUsd),
  };
}

/** What the most expensive round costs is made of. */
export type RoundPrices = {
  /** The mean cost of a recorded answer of the agent. Null: not known. */
  answerUsd: number | null;
  /** 0: no judge, or the project's own key pays. */
  judgeUsdPerToken: number;
  /** The rules that score each answer. */
  rules: number;
};

export type RoundFunds = {
  training: Pick<HarnessTrainingPort, "mayTrain">;
  prices(subject: UsageSubject): Promise<RoundPrices>;
  now: () => Date;
};

/** The tokens of one rule on one answer: a judge gets two questions with the whole task. */
const JUDGE_TOKENS = 20_000;

/**
 * The most that a round can cost. With an unknown cost of an answer it is only the part that is
 * known, and `known` is false.
 */
export function worstCost(
  { answerUsd, judgeUsdPerToken, rules }: RoundPrices,
  { answers, trains }: { answers: number; trains: boolean },
): { usd: number; known: boolean } {
  // The training also judges the recorded answers of its cases.
  const judged = answers + (trains ? MAX_NEW_CASES : 0);
  return {
    usd:
      (trains ? MODEL_CAP_USD : 0) +
      judged * rules * JUDGE_TOKENS * judgeUsdPerToken +
      answers * (answerUsd ?? 0),
    known: answerUsd !== null,
  };
}

export type FundsAnswer =
  | { ok: true; worstUsd: number; known: boolean }
  | { ok: false; code: "not_allowed" | "over_month"; message: string };

/** Whether a round may start: the edition allows it, and its worst case fits in what is left. */
export async function checkFunds(
  subject: UsageSubject,
  /** Null: a measurement. */
  part: CandidateKind | null,
  db: HarnessDb,
  funds: RoundFunds,
  plan = { answers: MAX_AGENT_ANSWERS, trains: true },
): Promise<FundsAnswer> {
  const { usd, known } = worstCost(await funds.prices(subject), plan);
  const allowed = await funds.training.mayTrain(subject, { part, maxCostUsd: known ? usd : null });
  if (!allowed.ok) return { ok: false, code: "not_allowed", message: allowed.message };
  const { leftUsd, limitUsd } = await monthBudget(subject.projectId, funds.now(), db);
  if (usd > leftUsd) {
    const message = `${plan.trains ? "A round" : "A measurement"} can cost up to ${fmtCost(usd)}, and only ${fmtCost(leftUsd)} of the monthly limit of ${fmtCost(limitUsd)} is left. Raise the limit, or wait for the next month.`;
    return { ok: false, code: "over_month", message };
  }
  return { ok: true, worstUsd: usd, known };
}

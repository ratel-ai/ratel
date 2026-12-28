import type { UsageLimitsPort, UsageSubject } from "@/lib/contracts/usage-limits";
import type { DailySpend } from "../../repositories/budget/daily-spend";

/**
 * The daily limit of the reference agent, for each organization and UTC day. Ratel pays for the
 * agent, so the limit holds also when the usage port gives none. Each model call holds its most
 * before it starts, in one statement of Postgres, so parallel runs cannot pass the limit together.
 */
export type AgentBudget = {
  /** Null when the call does not fit in what is left of the day. */
  hold(subject: UsageSubject, usd: number): Promise<BudgetHold | null>;
  limitUsd(subject: UsageSubject): Promise<number>;
};

export type BudgetHold = {
  /** Replaces the hold with what the call cost. Without it the hold stays: the call can be charged. */
  settle(usd: number): Promise<void>;
};

export const DEFAULT_DAILY_USD = 10;

export function agentBudget(deps: {
  limits: Pick<UsageLimitsPort, "dailyBudgetUsd">;
  spend: DailySpend;
  now(): Date;
}): AgentBudget {
  const limitUsd = async (subject: UsageSubject) =>
    (await deps.limits.dailyBudgetUsd(subject, "mcp_eval_agent")) ?? DEFAULT_DAILY_USD;
  return {
    limitUsd,
    async hold(subject, usd) {
      const { organizationId } = subject;
      // The day of the hold: a call that ends after midnight settles where it held.
      const day = deps.now().toISOString().slice(0, 10);
      const held = await deps.spend.hold(organizationId, day, usd, await limitUsd(subject));
      return held
        ? { settle: (spent) => deps.spend.settle(organizationId, day, usd, spent) }
        : null;
    },
  };
}

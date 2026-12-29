import type { UsageLimitsPort, UsageSubject } from "@/lib/contracts/usage-limits";
import type { HarnessRefusal } from "./run";

/** The daily limit of sandbox runs (`sandbox_runs_per_day`), asked before the runs start. */

export type SandboxBudget = {
  limits: Pick<UsageLimitsPort, "check">;
  /** The sandbox runs that the project started this UTC day. */
  runsToday(projectId: string): Promise<number>;
};

export async function checkSandboxBudget(
  { organizationId, projectId }: UsageSubject,
  what: string,
  amount: number,
  { limits, runsToday }: SandboxBudget,
): Promise<{ ok: true } | HarnessRefusal> {
  if (amount === 0) return { ok: true };
  const budget = await limits.check({ organizationId, projectId }, "sandbox_runs_per_day", {
    current: await runsToday(projectId),
    amount,
  });
  if (budget.ok) return { ok: true };
  return {
    ok: false,
    code: "limit_reached",
    message: `${what} ${amount} sandbox runs. ${budget.message}`,
  };
}

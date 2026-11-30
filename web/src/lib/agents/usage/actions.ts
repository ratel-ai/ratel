import { type AgentAccessDeps, authorizeAgent } from "@/lib/agents/threads/actions";
import type { AgentBudgetAnswer, AgentBudgetRequest } from "@/lib/contracts/entitlements";
import type { AgentUsageRow } from "./store";

/**
 * The agents' usage and limit state, on the console and on MCP (ADR-0014). Every member sees the
 * limit state; an organization admin sees the tokens and the cost per agent of the organization,
 * and a project's own credential (its key, its agent) those of its project only (spec 11).
 */

/** Which usage rows the reader sees: the organization's, its project's, or none. */
export type UsageView = "organization" | "project" | "none";

export const USAGE_WINDOWS = [7, 30] as const;
export type UsageWindow = (typeof USAGE_WINDOWS)[number];

export interface AgentUsageDeps extends AgentAccessDeps {
  /** Which usage rows the reader sees. */
  usageView(subject: { organizationId: string; actor: string }): Promise<UsageView>;
  usageByAgent(organizationId: string, since: Date): Promise<AgentUsageRow[]>;
  checkBudget(request: AgentBudgetRequest): Promise<AgentBudgetAnswer>;
  now(): Date;
}

export type AgentUsageResult =
  | {
      ok: true;
      organizationId: string;
      windowDays: UsageWindow;
      limit: AgentBudgetAnswer;
      /** Null for a member who is not an admin. */
      usage: {
        agents: AgentUsageRow[];
        totals: Omit<AgentUsageRow, "agent" | "projectId" | "projectName">;
      } | null;
    }
  | { ok: false; error: string };

/** The usage per agent in the window, and the limit state for the reader. */
export async function readAgentUsage(
  raw: unknown,
  deps: AgentUsageDeps,
): Promise<AgentUsageResult> {
  const input = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const access = await authorizeAgent(input.projectId, deps);
  if (!access.ok) return access;
  const { subject } = access;
  const windowDays: UsageWindow = input.windowDays === 30 ? 30 : 7;
  const since = new Date(deps.now().getTime() - windowDays * 86_400_000);
  const [limit, view] = await Promise.all([
    deps.checkBudget({ organizationId: subject.organizationId, userId: subject.actor }),
    deps.usageView(subject),
  ]);
  if (view === "none")
    return { ok: true, organizationId: subject.organizationId, windowDays, limit, usage: null };
  const rows = await deps.usageByAgent(subject.organizationId, since);
  const agents =
    view === "project" ? rows.filter((row) => row.projectId === subject.projectId) : rows;
  const totals = agents.reduce(
    (sum, row) => ({
      calls: sum.calls + row.calls,
      inputTokens: sum.inputTokens + row.inputTokens,
      outputTokens: sum.outputTokens + row.outputTokens,
      cachedTokens: sum.cachedTokens + row.cachedTokens,
      costUsd: sum.costUsd + row.costUsd,
    }),
    { calls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0 },
  );
  return {
    ok: true,
    organizationId: subject.organizationId,
    windowDays,
    limit,
    usage: { agents, totals },
  };
}

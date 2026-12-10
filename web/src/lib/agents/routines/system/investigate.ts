import { eq, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import { agentModelConfig } from "@/lib/agents/config";
import { agentsEnabled } from "@/lib/agents/gate";
import { agentUsage } from "@/lib/agents/schema";
import { createDrizzleThreadStore, type ThreadStore } from "@/lib/agents/threads/store";
import type { AgentToolset } from "@/lib/agents/tools/toolset";
import type { AgentBudgetAnswer, AgentBudgetRequest } from "@/lib/contracts/entitlements";
import { getDb } from "@/lib/platform/db/client";
import { checkAgentBudget } from "@/lib/platform/entitlements";
import { finishSweep } from "@/lib/views/health/issue-judge/find";
import {
  finishInvestigation,
  INVESTIGATION_AUTHOR,
  type InvestigationAgent,
  investigationSeams,
} from "@/lib/views/health/issue-judge/investigate";
import { enqueueCauseCheck } from "@/lib/views/health/issue-judge/job";

/**
 * The system routine `investigate_session_issues` (`sessionIssueAgent`): the Project Agent's side
 * of the issue investigations that `lib/views/health/issue-judge/investigate.ts` orders after
 * each signal run. It answers whether the agent can run for the organization (`agents` on and a
 * model), checks the agent's usage limit, and opens one thread per issue, whose first message
 * tells the agent what to read and to end with `record_issue_finding`. When a thread's run ends,
 * `endInvestigation` stores `unclear` for an investigation that recorded nothing.
 *
 * It is not a scheduled routine: the signal run's job starts it, so a project without the flag
 * gets no routine row and no run.
 */

type Db = ReturnType<typeof getDb>;

/** Owned (ADR-0004): every read is injectable, so the seam is testable without a model or a flag. */
export interface InvestigationAgentDeps {
  db?: () => Db;
  store?: () => Pick<ThreadStore, "postMessage">;
  modelConfigured?: () => boolean;
  agentsOn?: (organizationId: string) => Promise<boolean>;
  budget?: (request: AgentBudgetRequest) => Promise<AgentBudgetAnswer>;
  runBudgetUsd?: () => number;
}

export function projectAgentInvestigations(deps: InvestigationAgentDeps = {}): InvestigationAgent {
  return {
    async available(organization) {
      if (!(deps.modelConfigured ?? (() => agentModelConfig() !== null))()) return false;
      try {
        return await (deps.agentsOn ?? ((organizationId) => agentsEnabled({ organizationId })))(
          organization.id,
        );
      } catch {
        return false;
      }
    },
    async allows(organizationId, reserveUsd) {
      const answer = await (deps.budget ?? checkAgentBudget)({
        organizationId,
        userId: null,
        reserveUsd,
      });
      return answer.allowed;
    },
    runBudgetUsd: deps.runBudgetUsd ?? (() => getConfig().agents.runBudgetUsd),
    async open({ projectId, organizationId, text }) {
      const store = deps.store?.() ?? createDrizzleThreadStore((deps.db ?? getDb)());
      const posted = await store.postMessage({
        projectId,
        organizationId,
        authorId: INVESTIGATION_AUTHOR,
        authorName: "Session issues",
        text,
      });
      return { threadId: posted.threadId };
    },
  };
}

/** What a thread's model calls cost, from the agent's usage records. */
export async function threadCostUsd(threadId: string, db: Db = getDb()): Promise<number> {
  const [row] = await db
    .select({ usd: sql<string | number | null>`coalesce(sum(${agentUsage.costUsd}), 0)` })
    .from(agentUsage)
    .where(eq(agentUsage.threadId, threadId));
  return Number(row?.usd ?? 0);
}

/**
 * The end of an investigation or sweep thread's run: an investigation that recorded nothing is
 * unclear, a sweep is done and its pending proposals are queued for their count over the runs
 * (also when the run stopped on its budget); the spend is settled at what the thread cost.
 */
export async function endInvestigation(threadId: string, db: Db = getDb()): Promise<string> {
  const costUsd = () => threadCostUsd(threadId, db);
  const prove = (projectId: string) => enqueueCauseCheck(projectId, db);
  if (await finishSweep(threadId, db, { costUsd, prove })) return "sweep";
  return finishInvestigation(threadId, db, { costUsd });
}

/** What a thread's run spent so far: in all, in its dearest model call, and in how many calls. */
export interface ThreadSpend {
  spentUsd: number;
  maxCallUsd: number;
  calls: number;
}

export async function threadSpend(threadId: string, db: Db = getDb()): Promise<ThreadSpend> {
  const [row] = await db
    .select({
      spent: sql<string | number | null>`coalesce(sum(${agentUsage.costUsd}), 0)`,
      max: sql<string | number | null>`coalesce(max(${agentUsage.costUsd}), 0)`,
      calls: sql<string | number>`count(*)`,
    })
    .from(agentUsage)
    .where(eq(agentUsage.threadId, threadId));
  return {
    spentUsd: Number(row?.spent ?? 0),
    maxCallUsd: Number(row?.max ?? 0),
    calls: Number(row?.calls ?? 0),
  };
}

/**
 * Model calls kept in reserve: the call that reads this tool result, and the one that records,
 * each priced as the dearest call so far, with room for the run's worst-case estimate, which
 * prices a call above what it costs.
 */
export const RECORD_RESERVE_CALLS = 4;

export const BUDGET_NEAR_TEXT =
  "This run is near its budget: the next steps may not fit. Call record_issue_finding now with what you have (in a sweep, propose_session_issue what you found). Read nothing more.";

/** Whether the next calls of a run may reach its budget or its step limit. */
export function nearBudget(
  spend: ThreadSpend,
  limits: { budgetUsd: number; maxSteps: number },
): boolean {
  if (spend.calls === 0) return false;
  const left = limits.budgetUsd - spend.spentUsd;
  return left <= RECORD_RESERVE_CALLS * spend.maxCallUsd || spend.calls + 3 >= limits.maxSteps;
}

/**
 * An investigation or sweep thread's tools: each result carries {@link BUDGET_NEAR_TEXT} once the
 * run's next calls may reach its budget, so the run records its finding before it stops. The run,
 * its budget and its tools are unchanged otherwise.
 */
export function withInvestigationBudget(
  toolset: AgentToolset,
  context: {
    threadId: string;
    budgetUsd: number;
    maxSteps: number;
    spend?: (threadId: string) => Promise<ThreadSpend>;
  },
): AgentToolset {
  const spend = context.spend ?? ((threadId: string) => threadSpend(threadId));
  const tools = Object.fromEntries(
    Object.entries(toolset.tools).map(([name, tool]) => {
      const execute = tool.execute;
      if (!execute) return [name, tool];
      return [
        name,
        {
          ...tool,
          execute: async (input: unknown, options: Parameters<typeof execute>[1]) => {
            const output = await execute(input, options);
            if (!nearBudget(await spend(context.threadId), context)) return output;
            return output && typeof output === "object" && !Array.isArray(output)
              ? { ...output, budget: BUDGET_NEAR_TEXT }
              : { result: output, budget: BUDGET_NEAR_TEXT };
          },
        },
      ];
    }),
  );
  return { ...toolset, tools: tools as AgentToolset["tools"] };
}

// The investigations reach the agent through this seam: filled when the agents load.
investigationSeams.agent ??= projectAgentInvestigations();

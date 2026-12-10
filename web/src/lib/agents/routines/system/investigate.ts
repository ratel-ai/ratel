import { eq, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import { agentModelConfig } from "@/lib/agents/config";
import { agentsEnabled } from "@/lib/agents/gate";
import { agentUsage } from "@/lib/agents/schema";
import { createDrizzleThreadStore, type ThreadStore } from "@/lib/agents/threads/store";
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
 * unclear, a sweep is done; the spend is settled at what the thread cost.
 */
export async function endInvestigation(threadId: string, db: Db = getDb()): Promise<string> {
  const costUsd = () => threadCostUsd(threadId, db);
  if (await finishSweep(threadId, db, { costUsd })) return "sweep";
  return finishInvestigation(threadId, db, { costUsd });
}

// The investigations reach the agent through this seam: filled when the agents load.
investigationSeams.agent ??= projectAgentInvestigations();

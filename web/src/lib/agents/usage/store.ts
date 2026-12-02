import { and, desc, eq, gte, sql } from "drizzle-orm";
import { agentUsage } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";

/** One agent's model use in a window: calls, tokens and cost (ADR-0016). */
export type AgentUsageRow = {
  agent: string;
  projectId: string | null;
  projectName: string | null;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  costUsd: number;
};

/** An organization's agent usage since `since`, per agent, the most expensive first. */
export async function agentUsageByAgent(
  db: ReturnType<typeof getDb>,
  organizationId: string,
  since: Date,
): Promise<AgentUsageRow[]> {
  const cost = sql<number>`coalesce(sum(${agentUsage.costUsd}), 0)`;
  const rows = await db
    .select({
      agent: agentUsage.agent,
      projectId: agentUsage.projectId,
      projectName: projects.name,
      calls: sql<number>`count(*)::int`,
      inputTokens: sql<number>`coalesce(sum(${agentUsage.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${agentUsage.outputTokens}), 0)::int`,
      cachedTokens: sql<number>`coalesce(sum(${agentUsage.cachedTokens}), 0)::int`,
      costUsd: cost,
    })
    .from(agentUsage)
    .leftJoin(projects, eq(projects.id, agentUsage.projectId))
    .where(and(eq(agentUsage.organizationId, organizationId), gte(agentUsage.createdAt, since)))
    .groupBy(agentUsage.agent, agentUsage.projectId, projects.name)
    .orderBy(desc(cost));
  return rows.map((row) => ({ ...row, costUsd: Number(row.costUsd) }));
}

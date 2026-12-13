import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { traceTurns } from "@/lib/ledger/schema";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";

/**
 * The sources the picker lists (FCI-85): the agents and the MCP servers that a turn of the project
 * came from (`trace_turns.agent_key`, `mcp_server`), busiest first. These are exactly the values a
 * source filter can match, so a choice in the picker never reads as empty for lack of a name.
 */

export interface ProjectSource {
  key: string;
  turns: number;
}

export interface ProjectSources {
  agents: ProjectSource[];
  mcpServers: ProjectSource[];
}

/** The days of turns the picker looks at: the longest window a page shows. */
export const SOURCE_WINDOW_DAYS = 90;
/** The sources listed per kind at most. */
export const SOURCES_SHOWN = 50;

export async function loadProjectSources(
  projectId: string,
  db: Pick<BoundReadDb, "select">,
  now: Date = new Date(),
): Promise<ProjectSources> {
  const since = new Date(now.getTime() - SOURCE_WINDOW_DAYS * 86_400_000);
  const turns = sql<number>`count(*)::int`;
  const agents = await db
    .select({ key: sql<string>`${traceTurns.agentKey}`, turns })
    .from(traceTurns)
    .where(
      and(
        eq(traceTurns.projectId, projectId),
        isNotNull(traceTurns.agentKey),
        gte(traceTurns.endedAt, since),
      ),
    )
    .groupBy(traceTurns.agentKey)
    .orderBy(desc(turns), traceTurns.agentKey)
    .limit(SOURCES_SHOWN);
  const mcpServers = await db
    .select({ key: sql<string>`${traceTurns.mcpServer}`, turns })
    .from(traceTurns)
    .where(
      and(
        eq(traceTurns.projectId, projectId),
        isNotNull(traceTurns.mcpServer),
        gte(traceTurns.endedAt, since),
      ),
    )
    .groupBy(traceTurns.mcpServer)
    .orderBy(desc(turns), traceTurns.mcpServer)
    .limit(SOURCES_SHOWN);
  return { agents, mcpServers };
}

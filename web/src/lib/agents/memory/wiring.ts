import { type AuditSurface, createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { invalidateAgentViews } from "@/lib/agents/invalidate";
import type { AgentAccessDeps } from "@/lib/agents/threads/actions";
import { getDb } from "@/lib/platform/db/client";
import type { MemoryActionDeps } from "./actions";
import { createDrizzleMemoryStore } from "./store";

/**
 * The memory actions wired to the database: the console's server actions and the MCP operations
 * pass their own access check and surface. Both invalidate the agent's pages after a write.
 */
export function memoryActionDeps(access: AgentAccessDeps, surface: AuditSurface): MemoryActionDeps {
  const db = getDb();
  return {
    ...access,
    store: createDrizzleMemoryStore(db),
    audit: createDrizzleAuditStore(db),
    surface,
    invalidate: (projectId) => invalidateAgentViews(projectId),
    now: () => new Date(),
  };
}

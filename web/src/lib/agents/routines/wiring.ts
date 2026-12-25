import { getConfig } from "@/config";
import { type AuditSurface, createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { invalidateAgentViews } from "@/lib/agents/invalidate";
import type { AgentAccessDeps } from "@/lib/agents/threads/actions";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { getDb } from "@/lib/platform/db/client";
import type { RoutineActionDeps } from "./actions";
import { createDrizzleRoutineStore } from "./store";

/**
 * The routine actions wired to the database: the console's server actions and the MCP operations
 * pass their own access check, admin check and surface. Both invalidate the agent's pages after a
 * write.
 */
export function routineActionDeps(
  access: AgentAccessDeps,
  options: { surface: AuditSurface; isAdmin: RoutineActionDeps["isAdmin"] },
): RoutineActionDeps {
  const db = getDb();
  return {
    ...access,
    store: createDrizzleRoutineStore(db),
    audit: createDrizzleAuditStore(db),
    isAdmin: options.isAdmin,
    scheduleRun: (projectId) => scheduleProjectDrain(projectId),
    defaultBudgetUsd: getConfig().agents.runBudgetUsd,
    surface: options.surface,
    invalidate: (projectId) => invalidateAgentViews(projectId),
    now: () => new Date(),
  };
}

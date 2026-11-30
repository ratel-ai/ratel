import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { projectAgentAuth } from "@/lib/agents/runtime/job";
import type { AgentAccessDeps } from "@/lib/agents/threads/actions";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { getDb } from "@/lib/platform/db/client";
import type { ApplyResult, CardActionDeps } from "./actions";
import type { CardSurface } from "./domain";
import { createDrizzleCardStore } from "./store";
import type { Card } from "./types";

/**
 * The card actions wired to the database and to the Project Agent's identity: the console's
 * server actions and the MCP operations pass their own access check and surface.
 */
export function cardActionDeps(access: AgentAccessDeps, surface: CardSurface): CardActionDeps {
  const db = getDb();
  const threads = createDrizzleThreadStore(db);
  return {
    ...access,
    store: createDrizzleCardStore(db),
    audit: createDrizzleAuditStore(db),
    applyOperation: applyAsProjectAgent,
    postToThread: async (card, text) => {
      await threads.appendMessage({
        threadId: card.threadId,
        projectId: card.projectId,
        author: "system",
        parts: [{ type: "text", text }],
        runJobId: null,
      });
    },
    surface,
    now: () => new Date(),
  };
}

/**
 * Run an accepted card's operation as the Project Agent (D10): the toolset of the project's
 * service identity decides whether the operation exists now (flags, scope), and `dispatchOperation`
 * checks the params as for any MCP call.
 */
export async function applyAsProjectAgent(card: Card): Promise<ApplyResult> {
  if (!card.action) return { ok: false, message: "The card has no action." };
  const { operationId, params } = card.action;
  const auth = await projectAgentAuth(card.projectId);
  const { registry } = await buildAgentToolset({ auth });
  if (!registry.get(operationId)) {
    return { ok: false, message: `${operationId} is not available in this project now.` };
  }
  const result = await dispatchOperation(operationId, params, { registry, auth });
  return result.ok ? { ok: true, data: result.data } : { ok: false, message: result.message };
}

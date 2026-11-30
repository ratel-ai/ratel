import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { learnFromCard } from "@/lib/agents/memory/feedback";
import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import { projectAgentAuth } from "@/lib/agents/runtime/job";
import { slackSyncedCardStore } from "@/lib/agents/slack/synced-store";
import type { AgentAccessDeps } from "@/lib/agents/threads/actions";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import type { ApplyResult, CardActionDeps } from "./actions";
import type { CardSurface } from "./domain";
import type { Card } from "./types";

const logger = getLogger("agents/cards");

/**
 * The card actions wired to the database and to the Project Agent's identity: the console's
 * server actions and the MCP operations pass their own access check and surface.
 */
export function cardActionDeps(access: AgentAccessDeps, surface: CardSurface): CardActionDeps {
  const db = getDb();
  const threads = createDrizzleThreadStore(db);
  const audit = createDrizzleAuditStore(db);
  const memory = createDrizzleMemoryStore(db);
  return {
    ...access,
    // Each change reaches the card's Slack message (spec 9.3).
    store: slackSyncedCardStore(db),
    audit,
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
    // The card's answer stands when its memory fails; the log says so.
    learn: async (signal) => {
      try {
        await learnFromCard(signal, { store: memory, audit, surface });
      } catch (error) {
        logger.error(
          { err: error, project_id: signal.card.projectId, card_id: signal.card.id },
          "agent_memory_learn_failed",
        );
      }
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

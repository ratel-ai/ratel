import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { rejectRequestOfCard } from "@/lib/agents/fix-requests/decide";
import { liveDecideDeps } from "@/lib/agents/fix-requests/wiring";
import { invalidateAgentViews } from "@/lib/agents/invalidate";
import { learnFromCard } from "@/lib/agents/memory/feedback";
import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import { projectAgentAuth } from "@/lib/agents/runtime/job";
import { slackSyncedCardStore } from "@/lib/agents/slack/synced-store";
import type { AgentAccessDeps, AgentSubject } from "@/lib/agents/threads/actions";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { gitHubAppReady } from "@/lib/views/repositories/wiring";
import type { ApplyResult, CardActionDeps } from "./actions";
import { connectGitHubCard, type SetupCard } from "./connect-github";
import type { CardSurface } from "./domain";
import { type ApprovedCall, type ApproverRights, approverRefusal } from "./rights";
import type { Card } from "./types";

const logger = getLogger("agents/cards");

/**
 * The approver's rights in the card's organization, as their surface knows them: null when they
 * have none (not a member, or a credential that never approves).
 */
export type ApproverLookup = (subject: AgentSubject) => Promise<ApproverRights | null>;

/**
 * Ratel's own card of a member's list (`connect-github.ts`) on the database and this install's
 * GitHub App: for the card actions, the Overview and `get_overview`.
 */
export function memberSetupCard(
  rights: ApproverLookup,
  restricted: AgentAccessDeps["isRestricted"],
): SetupCard {
  return connectGitHubCard(getDb(), { rights, restricted, appReady: gitHubAppReady });
}

/**
 * The card actions wired to the database and to the Project Agent's identity: the console's
 * server actions, the MCP operations and the Slack buttons pass their own access check, surface
 * and approver rights.
 */
export function cardActionDeps(
  access: AgentAccessDeps,
  surface: CardSurface,
  approver: ApproverLookup,
): CardActionDeps {
  const db = getDb();
  const threads = createDrizzleThreadStore(db);
  const audit = createDrizzleAuditStore(db);
  const memory = createDrizzleMemoryStore(db);
  return {
    ...access,
    // Each change reaches the card's Slack message (spec 9.3).
    store: slackSyncedCardStore(db),
    setup: memberSetupCard(approver, access.isRestricted),
    audit,
    checkApprover: approverCheck(approver),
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
    // A rejected card of a fix rejects the fix's request; the card's reject stands when it fails.
    onRejected: async (card) => {
      try {
        await rejectRequestOfCard(card, liveDecideDeps());
      } catch (error) {
        logger.error(
          { err: error, project_id: card.projectId, card_id: card.id },
          "fix_request_reject_failed",
        );
      }
    },
    surface,
    // The console's server actions, MCP and Slack all invalidate the agent's pages.
    invalidate: (projectId) => invalidateAgentViews(projectId),
    now: () => new Date(),
  };
}

/**
 * Why the approver may not let the Project Agent make this call, or null when they may: the same
 * check for a card's accept and an inline approval (`threads/approval-actions.ts`).
 */
export function approverCheck(
  approver: ApproverLookup,
  prefix?: string,
): (call: ApprovedCall, subject: AgentSubject) => Promise<string | null> {
  return async (call, subject) => {
    const auth = await projectAgentAuth(call.projectId);
    const { registry } = await buildAgentToolset({ auth });
    return approverRefusal(
      call,
      await approver(subject),
      { registry, organization: auth.kind === "project-agent" ? auth.organization : null },
      prefix,
    );
  };
}

/**
 * Run an accepted card's operation as the Project Agent (D10): the toolset of the project's
 * service identity decides whether the operation exists now (flags, scope), and `dispatchOperation`
 * checks the params as for any MCP call.
 */
export async function applyAsProjectAgent(
  card: Pick<Card, "projectId" | "action">,
): Promise<ApplyResult> {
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

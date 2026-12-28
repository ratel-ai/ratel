import { z } from "zod";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { type InvalidateAgentViews, invalidateAgentViews } from "@/lib/agents/invalidate";
import {
  askOverview,
  MAX_CARDS_IN_VIEW,
  type OverviewActionDeps,
} from "@/lib/agents/overview/actions";
import { agentHref } from "@/lib/agents/paths";
import { createDrizzleApprovalStore } from "@/lib/agents/threads/approvals";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { projectScoped } from "@/lib/mcp/operations/params";
import { agentRefusal, mcpAgentAccess } from "@/lib/mcp/operations/project-agent";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { getDb } from "@/lib/platform/db/client";

/**
 * The Overview's agent as a setup, over MCP: ask from the Overview's box, or edit one card so its
 * run replaces it. It calls the same action as the console, behind the same access
 * check. Listed with the agent tools. The cards come back through list_agent_cards;
 * resolve_agent_card takes their `seen` key.
 */

export interface OverviewSetupOperationDeps {
  store(): OverviewActionDeps["store"];
  approvals(): OverviewActionDeps["approvals"];
  cards(): OverviewActionDeps["cards"];
  scheduleRun(projectId: string): void;
  /** Invalidates the agent's pages after an ask, as the console's action does. */
  invalidate: InvalidateAgentViews;
}

export const defaultOverviewSetupDeps: OverviewSetupOperationDeps = {
  store: () => createDrizzleThreadStore(getDb()),
  approvals: () => createDrizzleApprovalStore(getDb()),
  cards: () => createDrizzleCardStore(getDb()),
  scheduleRun: (projectId) => scheduleProjectDrain(projectId),
  invalidate: (projectId) => invalidateAgentViews(projectId),
};

const cardId = z.string().uuid();

export function overviewSetupOperations(
  deps: OverviewSetupOperationDeps = defaultOverviewSetupDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "ask_overview",
      domain: "writes",
      title: "Ask from the Overview",
      description:
        "Ask the project's agent from the Overview: it answers with cards, not a chat. With replace, it makes that card's next version (the card must be open). Without, it answers with up to 3 cards, new or replacing those in cardIds, and may rearrange your Overview (undo_overview_change takes it back). It runs in the background in a private thread; read the cards with list_agent_cards.",
      keywords: [
        "overview",
        "change a card",
        "edit a card",
        "revise card",
        "ask from the overview",
      ],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        text: z.string().min(1).max(8_000).describe("What to ask or change."),
        replace: cardId
          .optional()
          .describe("A card to change: its run makes the card's next version, which replaces it."),
        cardIds: z
          .array(cardId)
          .max(MAX_CARDS_IN_VIEW)
          .optional()
          .describe("The cards you have in view, from list_agent_cards: the run may replace them."),
      }),
      async execute(ctx, params) {
        const asked = await askOverview(
          { ...params, projectId: ctx.projectId },
          {
            ...mcpAgentAccess(ctx),
            store: deps.store(),
            approvals: deps.approvals(),
            cards: deps.cards(),
            scheduleRun: deps.scheduleRun,
          },
        );
        if (!asked.ok) throw agentRefusal(asked.error);
        deps.invalidate(ctx.projectId);
        return {
          data: {
            threadId: asked.threadId,
            messageId: asked.messageId,
            started: asked.started,
            href: agentHref(ctx.projectId, asked.threadId),
          },
          hint: params.replace
            ? "The agent makes the card's next version in the background. Call list_agent_cards in a few seconds: the new card replaces the old one (links.supersedes)."
            : "The agent answers with cards in the background. Call list_agent_cards in a few seconds.",
        };
      },
    }),
  ];
}

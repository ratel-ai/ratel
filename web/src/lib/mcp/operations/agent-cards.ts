import { z } from "zod";
import {
  actOnAgentCard,
  type CardActionDeps,
  changeAgentCardSettings,
  listAgentCards,
  readAgentCard,
} from "@/lib/agents/cards/actions";
import { DEFER_PRESETS } from "@/lib/agents/cards/defer";
import { cardDtos, oneCardDto } from "@/lib/agents/cards/dto";
import { CARD_CHANGED } from "@/lib/agents/cards/store";
import { type ApproverLookup, cardActionDeps } from "@/lib/agents/cards/wiring";
import type { AgentAccessDeps } from "@/lib/agents/threads/actions";
import { McpOperationError } from "@/lib/mcp/errors";
import { mcpActor } from "@/lib/mcp/operations/health";
import { callerRole } from "@/lib/mcp/operations/monitoring/deps";
import { projectScoped } from "@/lib/mcp/operations/params";
import { agentRefusal, mcpAgentAccess } from "@/lib/mcp/operations/project-agent";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { cardLook } from "@/lib/views/home/card-look-gate";
import { countedCards } from "@/lib/views/home/needs-you";

/**
 * The cards of "Needs you" over MCP (spec 8.3 to 8.5, D8): list them in the console's order, read
 * one, act on one (accept, reject with feedback, ack, skip, defer), and choose whether cards that
 * others resolved stay listed. Each calls the same action as the Overview widget, with the surface
 * `mcp` in the audit.
 */

export interface AgentCardOperationDeps {
  cardDeps(access: AgentAccessDeps, approver: ApproverLookup): CardActionDeps;
  cardLook: typeof cardLook;
}

export const defaultAgentCardDeps: AgentCardOperationDeps = {
  cardDeps: (access, approver) => cardActionDeps(access, "mcp", approver),
  cardLook,
};

const CARD_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$|^[0-9a-f]{8}$/i;

const cardIdParam = z
  .string()
  .min(8)
  .max(36)
  .refine((value) => CARD_ID.test(value), "Must be a card id or a short card id.")
  .describe(
    "The full card id, as list_agent_cards returns it, or the short id. The short id is the first 8 characters of the card id. If the short id matches more than one card of the project, the operation returns an error. Then use the full card id.",
  );

export function agentCardOperations(
  deps: AgentCardOperationDeps = defaultAgentCardDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "list_agent_cards",
      domain: "observability",
      title: "List the Needs you cards",
      description:
        "The project agent's cards for the caller, in the order of the Overview's Needs you: open proposals, then notifications and cards others resolved; severity, then recency. Each has its text, evidence, the proposal's operation call, who resolved it, and its actions. fix: a fix's stage, metric and evals. setup: Ratel's own card, not in count: a setup step (progress) or an offer, which a person opens.",
      keywords: ["needs you", "agent cards", "agent proposals", "notifications", "inbox"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const listed = await listAgentCards(
          { projectId: ctx.projectId },
          deps.cardDeps(mcpAgentAccess(ctx), mcpApprover(ctx)),
        );
        if (!listed.ok) throw agentRefusal(listed.error);
        const count = countedCards(listed.cards).length;
        return {
          data: {
            count,
            cards: await cardDtos(ctx.projectId, listed.cards),
            settings: listed.settings,
          },
          // Only a view draws the cards: it has them in the look of the console.
          ...(ctx.forView
            ? {
                view: {
                  look: await deps.cardLook({
                    ...(ctx.organizationId ? { organizationId: ctx.organizationId } : {}),
                    projectId: ctx.projectId,
                    actor: mcpActor(ctx.auth, ctx.projectId),
                  }),
                },
              }
            : {}),
          ...(count === 0 ? { hint: "Nothing needs you now." } : {}),
        };
      },
    }),
    defineOperation({
      id: "get_agent_card",
      domain: "observability",
      title: "Read a Needs you card",
      description:
        "One card of the project agent: its content, its state, who resolved it, the result or the failure of an accepted operation, and the caller's own state of it (skipped, acked, deferred until). cardId: the full card id or the short id. A card with setup takes skip only: a step for the project, as onboarding_skip_step does, the GitHub offer for you in the whole organization.",
      keywords: ["agent card", "proposal"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped, cardId: cardIdParam }),
      async execute(ctx, params) {
        const read = await readAgentCard(
          { projectId: ctx.projectId, cardId: params.cardId },
          deps.cardDeps(mcpAgentAccess(ctx), mcpApprover(ctx)),
        );
        if (!read.ok) throw agentRefusal(read.error);
        return { data: await oneCardDto(ctx.projectId, read.card) };
      },
    }),
    defineOperation({
      id: "resolve_agent_card",
      domain: "writes",
      title: "Act on a Needs you card",
      description:
        "Accept a proposal (its operation runs now as the Project Agent, audited with you as the approver), reject it with feedback, ack a notification or a card someone else resolved, or skip or defer a card for yourself only. The first resolution wins: a second one answers who resolved it first. cardId accepts the full card id or the short id.",
      keywords: ["accept proposal", "reject proposal", "ack", "skip", "defer", "snooze"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        cardId: cardIdParam,
        action: z.enum(["accept", "reject", "ack", "skip", "defer"]),
        feedback: z.string().max(2_000).optional().describe("For reject: why, in a few words."),
        seen: z
          .string()
          .max(40)
          .optional()
          .describe(
            "For accept: the card's seen key from list_agent_cards or get_agent_card. A card rewritten since is refused as a conflict instead of applied.",
          ),
        defer: z
          .object({
            preset: z.enum(DEFER_PRESETS as [string, ...string[]]),
            until: z.string().datetime({ offset: true }).optional().describe("For custom: when."),
            timeZone: z
              .string()
              .optional()
              .describe("An IANA time zone for 09:00; UTC by default."),
          })
          .optional()
          .describe("For defer: 1h, tomorrow_9, next_monday_9 or custom."),
      }),
      async execute(ctx, params) {
        const acted = await actOnAgentCard(
          { ...params, projectId: ctx.projectId },
          deps.cardDeps(mcpAgentAccess(ctx), mcpApprover(ctx)),
        );
        if (!acted.ok) {
          if (acted.error.startsWith("Already resolved by") || acted.error === CARD_CHANGED) {
            throw new McpOperationError("conflict", acted.error);
          }
          throw agentRefusal(acted.error);
        }
        return { data: await oneCardDto(ctx.projectId, acted.card) };
      },
    }),
    defineOperation({
      id: "change_agent_card_settings",
      domain: "writes",
      title: "Needs you settings",
      description:
        "Choose whether list_agent_cards and the Needs you widget show the cards that other members resolved, for you to ack (on by default).",
      keywords: ["hide resolved cards", "needs you settings"],
      scope: "project",
      mutates: true,
      params: z.object({ ...projectScoped, showResolvedByOthers: z.boolean() }),
      async execute(ctx, params) {
        const changed = await changeAgentCardSettings(
          { projectId: ctx.projectId, showResolvedByOthers: params.showResolvedByOthers },
          deps.cardDeps(mcpAgentAccess(ctx), mcpApprover(ctx)),
        );
        if (!changed.ok) throw agentRefusal(changed.error);
        return { data: changed.settings };
      },
    }),
  ];
}

/**
 * The MCP caller's rights as a card's approver: a project key's scopes, or a member's role in the
 * project's organization. The project's own agent never approves its cards.
 */
export function mcpApprover(ctx: OperationContext): ApproverLookup {
  return async () => {
    if (ctx.auth.kind === "api-key") return { kind: "api-key", scopes: ctx.auth.scopes };
    if (ctx.auth.kind !== "oauth") return null;
    const role = callerRole(ctx);
    return role ? { kind: "member", role } : null;
  };
}

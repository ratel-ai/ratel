import { agentHref } from "@/lib/agents/paths";
import { cardEffects } from "@/lib/views/home/effects";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { contentKey } from "./domain";
import type { CardView } from "./list";

/** A card as the browser and an MCP client get it: the Overview's own shape (`NeedsYouCard`). */
export type CardDto = NeedsYouCard;

export function cardDto(card: CardView): CardDto {
  return {
    id: card.id,
    kind: card.kind,
    status: card.status,
    outcome: card.outcome,
    severity: card.severity,
    title: card.title,
    summary: card.summary,
    why: card.why,
    evidence: card.evidence,
    visual: card.visual,
    action: card.action,
    threadId: card.threadId,
    threadHref: agentHref(card.projectId, card.threadId),
    findings: card.findings,
    resolution:
      card.resolvedBy && card.resolvedVia && card.resolvedAt
        ? {
            by: card.resolvedBy,
            name: card.resolvedByName,
            via: card.resolvedVia,
            at: card.resolvedAt.toISOString(),
          }
        : null,
    feedback: card.feedback,
    failure: card.failure,
    myState: card.myState
      ? {
          status: card.myState.status,
          deferredUntil: card.myState.deferredUntil?.toISOString() ?? null,
        }
      : null,
    actions: card.actions,
    links: card.links,
    origin: card.origin ? { ...card.origin, at: card.origin.at.toISOString() } : null,
    createdAt: card.createdAt.toISOString(),
    updatedAt: card.updatedAt.toISOString(),
    seen: contentKey(card),
    effects: cardEffects(card),
  };
}

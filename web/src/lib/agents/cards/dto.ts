import { fixIdsOf } from "@/lib/agents/fix-requests/card-visuals";
import { liveFixFaces } from "@/lib/agents/fix-requests/card-visuals-wiring";
import { agentHref } from "@/lib/agents/paths";
import type { FixCardVisual } from "@/lib/views/fix-requests/card-visual";
import { publishedOf } from "@/lib/views/fix-requests/handoff";
import { cardEffects } from "@/lib/views/home/effects";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { contentKey } from "./domain";
import type { CardView } from "./list";

/** A card as the browser and an MCP client get it: the Overview's own shape (`NeedsYouCard`). */
export type CardDto = NeedsYouCard;

/** Reads the faces of the cards that link a fix, by fix id (`agents/fix-requests/card-visuals`). */
export type FixFaces = (
  projectId: string,
  cards: readonly CardView[],
) => Promise<Map<string, FixCardVisual>>;

/**
 * Cards as the browser and an MCP client get them, each with its fix's face when it links one.
 * Every surface lists cards through this, so the console and MCP show the same facts.
 */
export async function cardDtos(
  projectId: string,
  cards: readonly CardView[],
  faces: FixFaces = liveFixFaces,
): Promise<CardDto[]> {
  const found = await faces(projectId, cards);
  return cards.map((card) => cardDto(card, faceOf(card, found)));
}

/** One card as `cardDtos` gives it. */
export async function oneCardDto(
  projectId: string,
  card: CardView,
  faces: FixFaces = liveFixFaces,
): Promise<CardDto> {
  const [dto] = await cardDtos(projectId, [card], faces);
  return dto as CardDto;
}

export function cardDto(card: CardView, fix: FixCardVisual | null = null): CardDto {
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
    threadHref: card.threadId ? agentHref(card.projectId, card.threadId) : null,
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
    fix,
    published: card.status === "resolved" ? publishedOf(card.result) : null,
    setup: card.setup,
  };
}

function faceOf(card: CardView, faces: Map<string, FixCardVisual>): FixCardVisual | null {
  for (const fixId of fixIdsOf(card)) {
    const face = faces.get(fixId);
    if (face) return face;
  }
  return null;
}

import { canonicalJson } from "@/lib/agents/cards/domain";

/**
 * What an Overview run is told (`overviewSetup`). The member works on the Overview's cards, not in
 * a chat: an edit of a card asks for that card's next version, which replaces it; an ask in the
 * HUD gets cards back, new ones or replacements of the cards in view, and may rearrange the
 * member's own Overview at once (`layout.ts`), which they take back with Undo. The run is a background ask
 * (`answerAsCard`), so a run that makes no card still leaves one with its answer.
 */

/** A card the member has in view, as the run reads it. */
export type InViewCard = {
  id: string;
  kind: "proposal" | "notification";
  title: string;
  summary: string;
  why: string | null;
  action: { operationId: string; params: Record<string, unknown> } | null;
};

/** The most cards the box's run may make. */
export const MAX_OVERVIEW_CARDS = 3;

export function overviewPrompt(input: { cards: readonly InViewCard[]; replace?: string }): string {
  if (!input.replace) return boxPrompt(input.cards);
  const replaced = input.cards.find((card) => card.id === input.replace);
  return replaced ? replyPrompt(replaced) : gonePrompt();
}

/** An edit of a card that was accepted, dismissed or replaced before the run started. */
function gonePrompt(): string {
  return `
## An edit of a card

The member asked to edit a card on the Overview, but that card is no longer open: it was accepted, dismissed or replaced meanwhile. Change nothing. Make exactly one notify_team card that says the card is no longer open, so there is nothing to edit. Do not answer in prose: the member sees only cards.`;
}

function replyPrompt(card: InViewCard): string {
  const { id, ...content } = card;
  return `
## An edit of a card

The member asked to edit this card on the Overview. Their message says what to change. Card ${id}:
${canonicalJson(content)}

Make the card's next version: exactly one card, with supersedes: ["${id}"]. Keep what the member did not ask to change, and say in the summary what changed. A proposal stays a propose_action with the same operation unless the member asks for another. If the change cannot be made, say why in one notify_team card that does not replace it. Do not answer in prose: the member sees only cards.`;
}

function boxPrompt(cards: readonly InViewCard[]): string {
  const inView = cards.length
    ? cards.map((card) => `- ${card.id} · ${card.kind} · ${card.title}`).join("\n")
    : "(no cards in view)";
  return `
## An ask on the Overview

The member asked this on the Overview, where they see the agent's cards, not a chat. Answer with cards, at most ${MAX_OVERVIEW_CARDS} cards: an answer or finding as notify_team, a change to make as propose_action. To change a card in view, make its new version with supersedes: [its id]. Cards in view:
${inView}

To change the member's Overview itself (which widgets it shows, where and how big; your own block of briefing and cards is the widget "agent"), read it with read_my_overview and change it with change_my_overview, one change per call. That applies at once and the member can Undo it, so make no card for it; a card is for what touches the project.

Do not answer in prose: the member sees only cards.`;
}

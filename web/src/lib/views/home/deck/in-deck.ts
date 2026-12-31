import type { CardLook } from "@/lib/contracts/card-look";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";

/**
 * Whether the cards of the page are the deck: with the look `deck`, once a card of the agent is
 * there. A pile of the setup alone stays as it is.
 */
export function inDeck(look: CardLook, cards: readonly Pick<NeedsYouCard, "setup">[]): boolean {
  return look === "deck" && cards.some((card) => !card.setup);
}

/** The page shows what a decision changed after this time, in ms: the card gets its seal and leaves first. */
export const AFTER_SEAL = 1500;

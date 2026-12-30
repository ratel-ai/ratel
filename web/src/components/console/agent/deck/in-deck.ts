import type { ReactNode } from "react";
import type { RecentWorkRow } from "@/lib/agents/cards/recent-work";
import type { CardLook } from "@/lib/contracts/card-look";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";

/** The page shows what a decision changed after this time, in ms: the card gets its seal and leaves first. */
export const AFTER_SEAL = 1500;

/** What the header line of the deck says of the finished cards, and opens. */
export type DoneLately = {
  /** How many were done this week, such as "5+"; null when none was. */
  count: string | null;
  rows: readonly RecentWorkRow[];
  /** What the last Accept or Ok came to: it stands in the place of the count for some seconds. */
  note?: ReactNode;
};

/**
 * Whether the cards of the page are the deck: with the look `deck`, once a card of the agent is
 * there. A pile of the setup alone stays as it is.
 */
export function inDeck(look: CardLook, cards: readonly NeedsYouCard[]): boolean {
  return look === "deck" && cards.some((card) => !card.setup);
}

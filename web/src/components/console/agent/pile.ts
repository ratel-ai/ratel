"use client";

import { useEffect, useState } from "react";
import { countedCards, type NeedsYouCard } from "@/lib/views/home/needs-you";

/** What each pile of cards does the same: which card is open, and where the focus goes. */

/** Where the focus goes when the last card leaves: the stack's heading, or what stands for it. */
export const HEADING = "data-card-stack-heading";
/** How many frames the focus waits for a card to leave the stack after an action. */
const FOCUS_FRAMES = 12;

export type Pile = {
  /** The place of the open card in the list. */
  at: number;
  /** Undefined when no card waits. */
  open: NeedsYouCard | undefined;
  count: number;
  /** Ratel's own card is in the pile, and asks for no decision: it is not one that waits. */
  waiting: number;
  /** Opens the card at a place; the list has no end. */
  go: (position: number) => void;
};

/**
 * The open card, by its id: it stays open while the list changes around it. When it leaves the list,
 * its place holds the next one. One front card for all the piles of the same cards: `front` is the
 * one of another pile, and `onFront` says ours.
 */
export function usePile(
  cards: readonly NeedsYouCard[],
  { front, onFront }: { front?: string | null; onFront?: (cardId: string) => void },
): Pile {
  const [shown, setShown] = useState<{ id: string | null; index: number }>(() => ({
    id: front ?? null,
    index: 0,
  }));
  const count = cards.length;
  const found = cards.findIndex((card) => card.id === shown.id);
  const at = found >= 0 ? found : count > 0 ? shown.index % count : 0;
  const open = cards[at];
  // The list changed around the open card, or the open card left: remember where things are now.
  if (open && (shown.id !== open.id || shown.index !== at)) setShown({ id: open.id, index: at });
  const openId = open?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new front from outside moves it.
  useEffect(() => {
    if (!front || front === openId) return;
    const index = cards.findIndex((card) => card.id === front);
    if (index >= 0) setShown({ id: front, index });
  }, [front]);
  useEffect(() => {
    if (openId) onFront?.(openId);
  }, [openId, onFront]);
  return {
    at,
    open,
    count,
    waiting: countedCards(cards).length,
    go: (position) => {
      const index = ((position % count) + count) % count;
      const card = cards[index];
      if (card) setShown({ id: card.id, index });
    },
  };
}

/**
 * After an action on a card (Accept, Ok, Not now, Dismiss): when the card left the stack, the
 * focus goes to the card that took its place, or to the heading (the empty state's, or the page's
 * own) when none is left. A card that stayed keeps the focus where it is. The list is drawn again
 * a moment after the action, so it looks for a few frames, also when the stack itself is gone by
 * then.
 */
export function focusAfterRemoval(
  stack: HTMLElement | null,
  cardId: string,
  framesLeft = FOCUS_FRAMES,
) {
  requestAnimationFrame(() => {
    const next = stack?.isConnected
      ? (stack.querySelector<HTMLElement>("[data-front] [data-card]") ??
        stack.querySelector<HTMLElement>("[data-card]"))
      : null;
    if (next?.dataset.card === cardId) {
      // Still there: not drawn again yet, or the card stays.
      if (framesLeft > 0) focusAfterRemoval(stack, cardId, framesLeft - 1);
      return;
    }
    (next ?? document.querySelector<HTMLElement>(`[${HEADING}]`))?.focus();
  });
}

"use client";

import "@ratel/design-system/deck-card.css";
import "./deck.css";
import { type KeyboardEvent, useId, useRef } from "react";
import { pileWords } from "@/lib/views/home/agent-recap";
import { cardPaper } from "@/lib/views/home/card-paper";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { AgentCard } from "../AgentCard";
import type { NeedsYouCardsProps } from "../NeedsYouCards";
import { focusAfterRemoval, HEADING, usePile } from "../pile";
import { DeckHeader } from "./DeckHeader";
import { DeckSeat } from "./DeckSeat";

/**
 * The agent's cards on the Overview as a deck (the look `deck`): a tall card at the left with the
 * others under it, each a little turned, and the evidence of the front card on the page beside it.
 * The front card gives its light to the page. Where the page is narrow the evidence goes under the
 * card. `AgentCard` has all that a card does; here is only where each one lies (`DeckSeat`).
 *
 * The place of each card comes from CSS alone (`deck.css`), so the server draws the last state.
 */

/** The front card and the ones that show under it. */
const SHOWN = 5;

export function CardDeck({
  projectId,
  cards,
  onAct,
  onDismiss,
  onReply,
  onSetup,
  linkedId,
  dismissErrors,
  title,
  notes,
  actions,
  done,
  footer,
  revisionFor,
  front,
  onFront,
  ownCard,
}: NeedsYouCardsProps) {
  const { at, open, count, waiting, go } = usePile(cards, { front, onFront });
  const headingId = useId();
  const deck = useRef<HTMLElement>(null);
  if (!open) return null;
  const next = () => go(at + 1);
  const previous = () => go(at - 1);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Only with the focus on the deck itself: inside a card the arrow keys move in its fields.
    if (event.target !== event.currentTarget) return;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next();
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") previous();
    else return;
    event.preventDefault();
  };
  // From the front to the back, so the front card is the first one for the keyboard.
  const shown = Array.from({ length: Math.min(SHOWN, count) }, (_, depth) => {
    const position = (at + depth) % count;
    return { depth, position, card: cards[position] as NeedsYouCard };
  });
  const own = ownCard?.(open);
  const words = pileWords({ waiting, cards: count, working: 0, done: 0, doneCapped: false });
  return (
    <section
      ref={deck}
      className="card-deck"
      aria-labelledby={headingId}
      aria-roledescription="card stack"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the deck takes the arrow keys.
      tabIndex={0}
      onKeyDown={onKeyDown}
      data-card-stack="large"
    >
      <div aria-hidden className="card-deck-light" data-glow={cardPaper(open)} />
      <DeckHeader
        title={title ?? words.title}
        heading={{ id: headingId, tabIndex: -1, [HEADING]: "" }}
        notes={notes}
        done={done}
        actions={actions}
        at={at}
        count={count}
        onPrevious={previous}
        onNext={next}
      />
      <div className="card-deck-table" data-deck="" data-own={own ? "" : undefined}>
        {own ? (
          // A card of the setup that the page draws itself: whole, in the place of card and evidence.
          <div className="card-deck-own" data-top="" data-front="">
            {own.node}
          </div>
        ) : null}
        {shown.map(({ depth, position, card }) =>
          own && depth === 0 ? null : (
            <AgentCard
              key={card.id}
              projectId={projectId}
              card={card}
              size="large"
              onAct={
                onAct
                  ? async (cardId, input) => {
                      const result = await onAct(cardId, input);
                      if (result.ok) focusAfterRemoval(deck.current, cardId);
                      return result;
                    }
                  : undefined
              }
              onDismiss={
                onDismiss
                  ? (dismissed, action) => {
                      onDismiss(dismissed, action);
                      focusAfterRemoval(deck.current, dismissed.id);
                    }
                  : undefined
              }
              linked={linkedId === card.id}
              onReply={onReply}
              onSetup={onSetup}
              dismissError={dismissErrors?.[card.id]}
              revision={revisionFor?.(card)}
              front={depth === 0}
              // The next card reads its evidence, so it is there when the card comes to the front.
              behind={depth > 1}
              frame={(parts) => (
                <DeckSeat
                  projectId={projectId}
                  parts={parts}
                  depth={depth}
                  onShow={() => go(position)}
                />
              )}
            />
          ),
        )}
      </div>
      {footer}
    </section>
  );
}

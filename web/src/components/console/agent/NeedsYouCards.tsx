"use client";

import { Badge } from "@ratel/design-system/badge";
import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { EmptyState } from "@ratel/design-system/states";
import { ChevronLeft, ChevronRight, Inbox } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from "react";
import { cardTopic } from "@/lib/views/home/card-topic";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import {
  AgentCard,
  type CardActInput,
  type CardActResult,
  type CardDismissAction,
  type StackSize,
} from "./AgentCard";
import { TOPIC_TINT } from "./AgentCardTopic";

/**
 * The cards of Needs you as a pile: a heading with how many cards wait, the open card on top and
 * up to two more under it, each lower, smaller and darker, in the tint of its own topic. A click on a card
 * behind, the Previous and Next buttons, or the arrow keys while the stack itself has the focus
 * bring a card forward. The open card is tracked by its id: it stays open while the list changes
 * around it (a new card, a poll). A card that leaves (accepted, acked, put off, dismissed) brings
 * the next one forward, and the focus goes to it, or to the heading when it was the last. Two sizes: `large` on the Overview, `compact` in the floating agent.
 * Without `onAct` (an MCP App view) the cards are read-only.
 */

export type {
  CardActInput,
  CardActResult,
  CardDismissAction,
  DeferChoice,
  StackSize,
} from "./AgentCard";

/** Card edges drawn behind the top card. */
const EDGES_BEHIND = 2;
/** How much lower each card under the top one sits, in px. */
const EDGE_STEP = { large: 14, compact: 10 } as const;
/** How dark each card under the top one is: further down, less light reaches it. */
const EDGE_SHADE = ["", "brightness-[0.94]", "brightness-[0.86]"] as const;
/** Where the focus goes when the last card leaves: the stack's heading, or what stands for it. */
const HEADING = "data-card-stack-heading";
/** How many frames the focus waits for a card to leave the stack after an action. */
const FOCUS_FRAMES = 12;

export function NeedsYouCards({
  projectId,
  cards,
  onAct,
  onDismiss,
  onReply,
  linkedId,
  dismissErrors,
  title = "Needs you",
  leading,
  footer,
  size = "large",
}: {
  projectId: string;
  cards: readonly NeedsYouCard[];
  /** Absent: the cards are read-only. */
  onAct?: (cardId: string, input: CardActInput) => Promise<CardActResult>;
  /** Dismiss with Undo: the card leaves the list at once. */
  onDismiss?: (card: NeedsYouCard, action: CardDismissAction) => void;
  /** Reply: link the page's agent text box to the card. */
  onReply?: (card: NeedsYouCard) => void;
  /** The card the agent's text box answers now. */
  linkedId?: string | null;
  /** Why a card's dismiss did not go through, by card id. */
  dismissErrors?: Readonly<Record<string, string>>;
  /** The stack's heading. */
  title?: string;
  /** Before the heading: the agent's portrait. */
  leading?: ReactNode;
  footer?: ReactNode;
  size?: StackSize;
}) {
  // The open card by id, and its place: when it leaves the list, its place holds the next one.
  const [shown, setShown] = useState<{ id: string | null; index: number }>({ id: null, index: 0 });
  const headingId = useId();
  const stack = useRef<HTMLElement>(null);
  if (cards.length === 0) {
    return (
      <div
        className="flex min-h-0 flex-1 flex-col outline-none"
        data-widget-empty="needs_you"
        tabIndex={-1}
        {...{ [HEADING]: "" }}
      >
        <EmptyState
          icon={Inbox}
          title="Nothing needs you"
          description="The agent puts its proposals and findings here. Ask it for one below."
          className="py-8"
        />
        {footer}
      </div>
    );
  }
  const count = cards.length;
  const found = cards.findIndex((card) => card.id === shown.id);
  const at = found >= 0 ? found : shown.index % count;
  const open = cards[at] as NeedsYouCard;
  // The list changed around the open card, or the open card left: remember where things are now.
  if (shown.id !== open.id || shown.index !== at) setShown({ id: open.id, index: at });
  const behind = Array.from({ length: Math.min(EDGES_BEHIND, count - 1) }, (_, step) => {
    const position = (at + step + 1) % count;
    return { step: step + 1, position, card: cards[position] as NeedsYouCard };
  });
  const go = (position: number) => {
    const index = ((position % count) + count) % count;
    setShown({ id: (cards[index] as NeedsYouCard).id, index });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Only with the focus on the stack itself: inside a card the arrow keys scroll it, and move
    // in its text fields.
    if (event.target !== event.currentTarget) return;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") go(at + 1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") go(at - 1);
    else return;
    event.preventDefault();
  };
  const stepPx = EDGE_STEP[size];
  const compact = size === "compact";
  return (
    <section
      ref={stack}
      className={cn("flex min-h-0 flex-1 flex-col outline-none", compact ? "gap-2" : "gap-3")}
      aria-labelledby={headingId}
      aria-roledescription="card stack"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the stack takes the arrow keys.
      tabIndex={0}
      onKeyDown={onKeyDown}
      data-card-stack={size}
    >
      <header
        className={cn(
          "flex items-center gap-2",
          // Over the page, the heading needs the cards' glass to stay readable.
          compact && "surface-glass self-center rounded-full py-1 pr-1.5 pl-3",
        )}
      >
        {leading}
        <h2
          id={headingId}
          tabIndex={-1}
          className="rounded-sm text-ui font-medium text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus"
          {...{ [HEADING]: "" }}
        >
          {title}
        </h2>
        <Badge tone="accent" className="tabular-nums">
          {count} waiting
        </Badge>
        {count > 1 ? (
          <nav className="ml-auto flex items-center gap-0.5" aria-label="Cards">
            <IconButton
              label="Previous card"
              size="icon-sm"
              className="rounded-full"
              icon={<ChevronLeft aria-hidden />}
              onClick={() => go(at - 1)}
            />
            <span className="px-1 text-xs text-fg-subtle tabular-nums" aria-live="polite">
              {at + 1} of {count}
            </span>
            <IconButton
              label="Next card"
              size="icon-sm"
              className="rounded-full"
              icon={<ChevronRight aria-hidden />}
              onClick={() => go(at + 1)}
            />
          </nav>
        ) : null}
      </header>
      <div className="relative isolate" style={{ marginBottom: behind.length * stepPx }}>
        {behind.map(({ step, position, card }) => (
          <button
            key={card.id}
            type="button"
            onClick={() => go(position)}
            aria-label={`Show the card ${card.title}`}
            // A card of the pile: the surface of its own topic, lower, smaller and darker.
            data-pile
            className={cn(
              "surface-lifted absolute inset-0 origin-bottom outline-none transition-[transform,filter] duration-200 ease-enter hover:brightness-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus motion-reduce:transition-none",
              TOPIC_TINT[cardTopic(card).tone],
              EDGE_SHADE[step],
            )}
            style={{
              zIndex: -step,
              transform: `translateY(${step * stepPx}px) scale(${1 - step * 0.045})`,
            }}
          />
        ))}
        <div key={open.id} className="card-stack-enter relative">
          <AgentCard
            projectId={projectId}
            card={open}
            size={size}
            onAct={
              onAct
                ? async (cardId, input) => {
                    const result = await onAct(cardId, input);
                    if (result.ok) focusAfterRemoval(stack.current, cardId);
                    return result;
                  }
                : undefined
            }
            onDismiss={
              onDismiss
                ? (card, action) => {
                    onDismiss(card, action);
                    focusAfterRemoval(stack.current, card.id);
                  }
                : undefined
            }
            linked={linkedId === open.id}
            onReply={onReply}
            dismissError={dismissErrors?.[open.id]}
          />
        </div>
      </div>
      {footer}
    </section>
  );
}

/**
 * After an action on a card (Accept, Ok, Not now, Dismiss): when the card left the stack, the
 * focus goes to the card that took its place, or to the heading (the empty state's, or the page's
 * own) when none is left. A card that stayed keeps the focus where it is. The list is drawn again
 * a moment after the action, so it looks for a few frames, also when the stack itself is gone by
 * then.
 */
function focusAfterRemoval(stack: HTMLElement | null, cardId: string, framesLeft = FOCUS_FRAMES) {
  requestAnimationFrame(() => {
    const next = stack?.isConnected ? stack.querySelector<HTMLElement>("[data-card]") : null;
    if (next?.dataset.card === cardId) {
      // Still there: not drawn again yet, or the card stays.
      if (framesLeft > 0) focusAfterRemoval(stack, cardId, framesLeft - 1);
      return;
    }
    (next ?? document.querySelector<HTMLElement>(`[${HEADING}]`))?.focus();
  });
}

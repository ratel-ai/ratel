"use client";

import { Badge } from "@ratel/design-system/badge";
import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { EmptyState } from "@ratel/design-system/states";
import { ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Inbox } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { cardTopic } from "@/lib/views/home/card-topic";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import {
  AgentCard,
  type CardActInput,
  type CardActResult,
  type CardDismissAction,
  type CardRevision,
  type StackSize,
} from "./AgentCard";
import { TOPIC_TINT, TopicTag } from "./AgentCardTopic";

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
  CardRevision,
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
/** A drag starts after this many px across, and sends the card away past the distance or the speed. */
const DRAG_START = 6;
const DRAG_AWAY = 96;
const FLICK_SPEED = 0.5;
/** What a drag never starts on: the card's own controls and its text fields. */
const CONTROLS =
  "button, a, input, textarea, select, summary, label, [role='button'], [contenteditable]";
/** How the deck moves: out of a press, out of a flick, and back when let go too soon. */
const DECK_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const FLICK_EASE = "cubic-bezier(0.2, 0.7, 0.3, 1)";
const SETTLE = { duration: 260, easing: "cubic-bezier(0.34, 1.3, 0.64, 1)" } as const;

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
  condensed = false,
  onFold,
  revisionFor,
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
  /** One line for the open card, with the arrows: the stack folded over a conversation. */
  condensed?: boolean;
  /** Fold (true) or unfold (false) the stack: a button for it in the heading. */
  onFold?: (fold: boolean) => void;
  /** The Overview's setup: Edit makes the open card's next version in place. */
  revisionFor?: (card: NeedsYouCard) => CardRevision;
}) {
  // The open card by id, and its place: when it leaves the list, its place holds the next one.
  const [shown, setShown] = useState<{ id: string | null; index: number }>({ id: null, index: 0 });
  const headingId = useId();
  const stack = useRef<HTMLElement>(null);
  // The open card, moved by a drag; whether a card is on its way out; whether the last press was a drag.
  const top = useRef<HTMLDivElement>(null);
  const deck = useRef<HTMLDivElement>(null);
  const leaving = useRef(false);
  const dragged = useRef(false);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    dx: number;
    t: number;
    v: number;
    on: boolean;
  } | null>(null);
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
  // On the page the stack moves as one deck. The open card goes off to a side and the cards under
  // it come up a step with it; the one before comes back in from the left and pushes the deck down.
  // A drag moves the card and lifts the deck as far as it goes. In the floating agent and with
  // reduced motion the card just changes.
  const swipeable = size === "large";
  const still = () =>
    !swipeable ||
    !top.current ||
    !deck.current ||
    matchMedia("(prefers-reduced-motion: reduce)").matches;
  /** Where the deck is: 0 at rest, 1 when every card under the open one stands a step higher. */
  const lift = (p: number, ms: number | null) => {
    const node = deck.current;
    if (!node) return;
    if (ms === null) {
      node.dataset.instant = "";
      node.style.setProperty("--p", String(p));
      void node.offsetWidth;
      delete node.dataset.instant;
      return;
    }
    node.style.setProperty("--deck-ms", `${ms}ms`);
    node.style.setProperty("--p", String(p));
  };
  const away = (side: -1 | 1, fromX = 0, speed = 0) => {
    if (leaving.current) return;
    if (still()) {
      go(at + 1);
      return;
    }
    const node = top.current as HTMLDivElement;
    leaving.current = true;
    const to = side * (node.offsetWidth * 0.7 + 40);
    // A flick keeps its own speed; a press of the arrows takes the usual time.
    const ms = speed > 0 ? Math.min(240, Math.max(120, Math.abs(to - fromX) / speed)) : 220;
    lift(1, ms);
    const motion = node.animate(
      [
        { transform: tilt(fromX), opacity: 1 },
        { opacity: 1, offset: 0.45 },
        { transform: tilt(to), opacity: 0 },
      ],
      { duration: ms, easing: speed > 0 ? FLICK_EASE : DECK_EASE, fill: "forwards" },
    );
    motion.onfinish = () => {
      flushSync(() => go(at + 1));
      lift(0, null);
      leaving.current = false;
    };
  };
  const back = () => {
    if (leaving.current) return;
    if (still()) {
      go(at - 1);
      return;
    }
    leaving.current = true;
    flushSync(() => go(at - 1));
    // The card that was open is now the first under it: it starts where it was and steps down.
    lift(1, null);
    lift(0, 240);
    const node = top.current;
    const motion = node?.animate(
      [
        { transform: tilt(-(node.offsetWidth * 0.7 + 40)), opacity: 0 },
        { opacity: 1, offset: 0.55 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 240, easing: DECK_EASE },
    );
    if (motion) motion.onfinish = () => (leaving.current = false);
    else leaving.current = false;
  };
  const next = () => away(-1);
  const previous = back;
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    if (!swipeable || count < 2 || event.button !== 0 || leaving.current) return;
    if ((event.target as Element).closest(CONTROLS)) return;
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dx: 0,
      t: event.timeStamp,
      v: 0,
      on: false,
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const press = drag.current;
    if (!press || press.id !== event.pointerId) return;
    const dx = event.clientX - press.x;
    if (!press.on) {
      if (Math.abs(dx) < DRAG_START) return;
      // Up or down is a scroll, or a selection: not a drag.
      if (Math.abs(event.clientY - press.y) > Math.abs(dx)) {
        drag.current = null;
        return;
      }
      press.on = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.dataset.dragging = "";
      deck.current?.setAttribute("data-instant", "");
      window.getSelection()?.removeAllRanges();
    }
    const elapsed = event.timeStamp - press.t;
    if (elapsed > 0) press.v = 0.6 * ((dx - press.dx) / elapsed) + 0.4 * press.v;
    press.dx = dx;
    press.t = event.timeStamp;
    event.currentTarget.style.transform = tilt(dx);
    deck.current?.style.setProperty(
      "--p",
      String(Math.min(1, Math.abs(dx) / (event.currentTarget.offsetWidth * 0.6))),
    );
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const press = drag.current;
    drag.current = null;
    if (!press?.on) return;
    dragged.current = true;
    const node = event.currentTarget;
    delete node.dataset.dragging;
    deck.current?.removeAttribute("data-instant");
    const far = Math.abs(press.dx) > Math.min(DRAG_AWAY, node.offsetWidth * 0.25);
    const flick = Math.abs(press.v) > FLICK_SPEED && Math.sign(press.v) === Math.sign(press.dx);
    node.style.transform = "";
    if (event.type === "pointerup" && (far || flick)) {
      away(press.dx < 0 ? -1 : 1, press.dx, Math.abs(press.v));
      return;
    }
    // Let go too soon: the card and the deck go back.
    lift(0, 260);
    node.animate([{ transform: tilt(press.dx) }, { transform: "none" }], SETTLE);
  };
  // A drag ends on a click: it must not press what it ended on.
  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!dragged.current) return;
    dragged.current = false;
    event.preventDefault();
    event.stopPropagation();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Only with the focus on the stack itself: inside a card the arrow keys scroll it, and move
    // in its text fields.
    if (event.target !== event.currentTarget) return;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next();
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") previous();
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
          // Over the page, the heading needs the cards' glass to stay readable. The floating
          // agent stands on the bottom of the window, so its heading goes under the cards: there
          // it keeps its place when a card of another height comes forward.
          compact && "surface-glass order-last self-center rounded-full py-1 pr-1.5 pl-3",
          // Folded: the open card's topic and title in one line, over the conversation.
          condensed && "surface-lifted rounded-xl py-1.5 pr-1.5 pl-3.5",
        )}
        data-stack-bar={condensed ? "" : undefined}
      >
        {leading}
        <h2
          id={headingId}
          tabIndex={-1}
          className={cn(
            "rounded-sm text-ui font-medium text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus",
            // On the page the conversation says how many wait: the heading is for a reader only.
            !compact && "sr-only",
          )}
          {...{ [HEADING]: "" }}
        >
          {compact ? title : `${title}: ${count} waiting`}
        </h2>
        {condensed ? (
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-focus"
            onClick={() => onFold?.(false)}
          >
            <TopicTag topic={cardTopic(open)} />
            <span className="truncate text-ui text-fg">{open.title}</span>
          </button>
        ) : null}
        {compact ? (
          <Badge tone="accent" className="tabular-nums">
            {count} waiting
          </Badge>
        ) : null}
        {count > 1 ? (
          <nav className="ml-auto flex items-center gap-0.5" aria-label="Cards">
            <IconButton
              label="Previous card"
              size="icon-sm"
              className="rounded-full"
              icon={<ChevronLeft aria-hidden />}
              onClick={previous}
            />
            <span className="px-1 text-xs text-fg-subtle tabular-nums" aria-live="polite">
              {at + 1} of {count}
            </span>
            <IconButton
              label="Next card"
              size="icon-sm"
              className="rounded-full"
              icon={<ChevronRight aria-hidden />}
              onClick={next}
            />
          </nav>
        ) : null}
        {onFold ? (
          <IconButton
            label={condensed ? "Show the card" : "Fold the cards"}
            size="icon-sm"
            className={cn("rounded-full", count > 1 ? "" : "ml-auto")}
            icon={condensed ? <ChevronsUpDown aria-hidden /> : <ChevronsDownUp aria-hidden />}
            onClick={() => onFold(!condensed)}
          />
        ) : null}
      </header>
      {condensed ? null : (
        <div
          ref={deck}
          className="relative isolate"
          style={{ marginBottom: behind.length * stepPx }}
          data-deck={swipeable ? "" : undefined}
        >
          <div
            key={open.id}
            ref={top}
            className={cn("relative", swipeable ? "touch-pan-y" : "card-stack-enter")}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onClickCapture={onClickCapture}
            data-swipe={swipeable && count > 1 ? "" : undefined}
          >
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
              revision={revisionFor?.(open)}
            />
          </div>
          {behind.map(({ step, position, card }) => (
            <div
              key={card.id}
              // A card of the pile: the surface of its own topic, lower, smaller and darker. After
              // the open card in the page, so the open one is the stack's first card.
              data-pile={step}
              className={cn(
                "surface-lifted absolute inset-0 origin-bottom overflow-hidden transition-[transform,filter] duration-200 ease-enter hover:brightness-100 motion-reduce:transition-none",
                TOPIC_TINT[cardTopic(card).tone],
                EDGE_SHADE[step],
              )}
              style={{
                zIndex: -step,
                // On the page the deck's lift (`--p`) brings each card a step up.
                transform: swipeable
                  ? `translateY(calc((${step} - var(--p, 0)) * ${stepPx}px)) scale(calc(1 - (${step} - var(--p, 0)) * 0.045))`
                  : `translateY(${step * stepPx}px) scale(${1 - step * 0.045})`,
              }}
            >
              {swipeable && step === 1 ? (
                // The next card's words, there already as the open card goes off: they show as the
                // deck lifts. Only a picture of it: the card itself takes the open place.
                <div inert aria-hidden data-pile-face>
                  <AgentCard projectId={projectId} card={card} size={size} />
                </div>
              ) : null}
              <button
                type="button"
                onClick={() => (position === (at + 1) % count ? next() : go(position))}
                aria-label={`Show the card ${card.title}`}
                className="absolute inset-0 rounded-[inherit] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              />
            </div>
          ))}
        </div>
      )}
      {footer}
    </section>
  );
}

/** The open card moved across by a drag, turned a little the way it goes. */
function tilt(x: number): string {
  return `translateX(${x}px) rotate(${x * 0.012}deg)`;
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

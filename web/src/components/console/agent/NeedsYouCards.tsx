"use client";

import { Badge } from "@ratel/design-system/badge";
import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { EmptyState } from "@ratel/design-system/states";
import { ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Inbox } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { cardTopic } from "@/lib/views/home/card-topic";
import { countedCards, type NeedsYouCard } from "@/lib/views/home/needs-you";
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

/**
 * The floating agent's pile, which its toasts join in front (`Toaster` placement `pile`): each
 * place further back is a step higher and smaller, for a card as for a toast. It stands on the
 * bottom of the window, so it grows up, where there is room.
 */
const PILE_STEP_PX = 10;
const PILE_SCALE = 0.05;
/** The places of the floating agent's pile that show: the front one and two behind it. */
const PILE_SHOWN = 3;
/** The cards of the floating agent's pile that are drawn (the pile is as tall as the tallest). */
const HUD_CARDS = 12;
/** How long a card that left the floating agent's pile is drawn, on its way out. */
const LEAVE_MS = 280;
/** The floating agent's pile: a card sent to the back (or brought from it) goes out its way first. */
const THROW_MS = 380;
/** The way to the back takes a little longer: out to a stop, then under the pile. */
const AWAY_MS = 460;
/** How far a drag of the front card brings the card under it, before the release: a hint. */
const REVEAL_MAX = 0.25;
const THROW = "hud-throw";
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
/** A drag starts after this many px up or down, and sends the card to the back past the distance or the speed. */
const DRAG_START = 6;
const DRAG_AWAY = 72;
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
  bare = false,
  emptyDescription = "The agent puts its proposals and findings here. Ask it for one below.",
  front,
  onFront,
  toastsInFront = 0,
  onShowCard,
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
  /** No heading row, for a reader only: the pile's edges say there are more (the HUD). */
  bare?: boolean;
  /** With no card: where the cards come from, and how to ask for one. */
  emptyDescription?: string;
  /** The card in front of another pile of the same cards: this pile shows it in front too. */
  front?: string | null;
  /** Says which card is in front, for the other piles. */
  onFront?: (cardId: string) => void;
  /** The floating agent: how many toasts stand in front of the cards, in the same pile. */
  toastsInFront?: number;
  /** The floating agent: a press on the card behind the toasts brings it back (closes them). */
  onShowCard?: () => void;
}) {
  // The open card by id, and its place: when it leaves the list, its place holds the next one.
  const [shown, setShown] = useState<{ id: string | null; index: number }>(() => ({
    id: front ?? null,
    index: 0,
  }));
  // One front card for the page's pile and the HUD's: take the other's, and say ours.
  const frontNow =
    cards.length > 0
      ? (cards.find((card) => card.id === shown.id) ?? cards[shown.index % cards.length])?.id
      : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new front from outside moves it.
  useEffect(() => {
    if (!front || front === frontNow) return;
    const index = cards.findIndex((card) => card.id === front);
    if (index >= 0) setShown({ id: front, index });
  }, [front]);
  useEffect(() => {
    if (frontNow) onFront?.(frontNow);
  }, [frontNow, onFront]);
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
    dy: number;
    t: number;
    v: number;
    on: boolean;
  } | null>(null);
  // Ends the deck's move at once, when a new drag starts before it is over.
  const finishNow = useRef<(() => void) | null>(null);
  // This render's moves, for a drag that outlives the render it started in.
  const latest = useRef<{
    away: (side: -1 | 1, fromY?: number, speed?: number) => void;
    lift: (p: number, ms: number | null) => void;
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
          description={emptyDescription}
          className="py-8"
        />
        {footer}
      </div>
    );
  }
  const count = cards.length;
  const found = cards.findIndex((card) => card.id === shown.id);
  // Ratel's own card is in the pile, and asks for no decision: it is not one that waits.
  const waiting = countedCards(cards).length;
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
  // On the page the stack moves as one deck. The open card goes to the back, the last of the pile,
  // and the cards under it come up a step; the last one comes out from under the pile and pushes
  // the deck down. A drag up or down moves the card and lifts the deck as far as it goes. In the floating agent and with
  // reduced motion the card just changes.
  const swipeable = size === "large" && !bare;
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
  /**
   * The deck goes from one card's height to another's while the cards move, instead of jumping
   * when the new open card takes its place: the cards of the pile fill the deck, so they follow.
   * Returns the end, which gives the deck back its own height.
   */
  const resize = (from: number, to: number, ms: number) => {
    const node = deck.current;
    if (!node || Math.abs(from - to) < 1) return () => {};
    const motion = node.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: ms,
      easing: DECK_EASE,
      fill: "forwards",
    });
    return () => motion.cancel();
  };
  // How the card it moves stands in the pile: further down, smaller and darker.
  const slot = (step: number) => `translateY(${step * stepPx}px) scale(${1 - step * 0.045})`;
  /** The open card goes to the back of the pile, the last one: out its way, then under the others. */
  const away = (side: -1 | 1, fromY = 0, speed = 0) => {
    if (leaving.current) return;
    if (still()) {
      go(at + 1);
      return;
    }
    const node = top.current as HTMLDivElement;
    leaving.current = true;
    const out = side * (node.offsetHeight * 0.35 + 24);
    // A flick keeps its own speed; a press of the arrows takes the usual time.
    const ms = speed > 0 ? Math.min(420, Math.max(300, Math.abs(out - fromY) / speed + 220)) : 380;
    // Where it ends: the last place of the pile, under the others, never faded. A longer pile
    // puts another card there at once: only its edge shows, so the change is not seen.
    const last = Math.min(EDGES_BEHIND, count - 1);
    const shows = count - 1 <= EDGES_BEHIND;
    lift(1, ms * 0.5);
    // The next card's height, from its words in the pile, where nothing cuts them.
    const face = deck.current?.querySelector<HTMLElement>("[data-pile-face]");
    const settle = resize(node.offsetHeight, face?.offsetHeight ?? node.offsetHeight, ms * 0.7);
    const motion = node.animate(
      [
        { transform: drawn(fromY), zIndex: 1, filter: "brightness(1)", opacity: 1 },
        { transform: drawn(out), zIndex: 1, offset: 0.42 },
        { zIndex: -EDGES_BEHIND - 1, offset: 0.43 },
        {
          transform: slot(last),
          zIndex: -EDGES_BEHIND - 1,
          filter: "brightness(0.86)",
        },
      ],
      { duration: ms, easing: speed > 0 ? FLICK_EASE : DECK_EASE, fill: "forwards" },
    );
    const done = () => {
      finishNow.current = null;
      flushSync(() => go(at + 1));
      // The card that takes the last place is there already, the sent one's look: no fade in.
      if (!shows) {
        for (const motion of deck.current
          ?.querySelector(`[data-pile="${last}"]`)
          ?.getAnimations() ?? []) {
          motion.finish();
        }
      }
      settle();
      lift(0, null);
      leaving.current = false;
    };
    motion.onfinish = done;
    finishNow.current = () => {
      motion.onfinish = null;
      motion.cancel();
      done();
    };
  };
  /** The last card of the pile comes out from under it to the front. */
  const back = () => {
    if (leaving.current) return;
    if (still()) {
      go(at - 1);
      return;
    }
    leaving.current = true;
    const before = top.current?.offsetHeight ?? 0;
    flushSync(() => go(at - 1));
    // The card that was open is now the first under it: it starts where it was and steps down.
    lift(1, null);
    lift(0, 240);
    const node = top.current;
    const settle = resize(before, node?.offsetHeight ?? before, 300);
    const out = -((node?.offsetHeight ?? 0) * 0.35 + 24);
    const motion = node?.animate(
      [
        {
          transform: slot(Math.min(EDGES_BEHIND, count - 1)),
          zIndex: -EDGES_BEHIND - 1,
          filter: "brightness(0.86)",
        },
        { transform: drawn(out), zIndex: -EDGES_BEHIND - 1, offset: 0.5 },
        { zIndex: 1, offset: 0.51 },
        { transform: "none", zIndex: 1, filter: "brightness(1)" },
      ],
      { duration: 380, easing: DECK_EASE },
    );
    const done = () => {
      finishNow.current = null;
      settle();
      leaving.current = false;
    };
    if (!motion) return done();
    motion.onfinish = done;
    finishNow.current = () => {
      motion.onfinish = null;
      motion.cancel();
      done();
    };
  };
  // The HUD's deck moves each card to its new place by itself: a press only changes the places, so
  // presses as fast as they come keep it moving on.
  const next = () => (bare ? go(at + 1) : away(1));
  const previous = () => (bare ? go(at - 1) : back());
  latest.current = { away, lift };
  // The press is followed on the window: a fast drag leaves the card before the first move, and a
  // drag that starts while the deck still moves ends that move first, so drags can follow at once.
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    if (!swipeable || count < 2 || event.button !== 0) return;
    // A press on the pile counts too: while the deck moves, the next card is where the open one was.
    const target = event.target as Element;
    if (!target.closest("[data-pile]") && target.closest(CONTROLS)) return;
    finishNow.current?.();
    const press = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dy: 0,
      t: event.timeStamp,
      v: 0,
      on: false,
    };
    drag.current = press;
    const move = (moved: globalThis.PointerEvent) => {
      const node = top.current;
      if (drag.current !== press || moved.pointerId !== press.id || !node) return;
      const dy = moved.clientY - press.y;
      if (!press.on) {
        if (Math.abs(dy) < DRAG_START) return;
        // Across is a selection: not a drag.
        if (Math.abs(moved.clientX - press.x) > Math.abs(dy)) {
          stop();
          return;
        }
        press.on = true;
        node.dataset.dragging = "";
        deck.current?.setAttribute("data-instant", "");
        // A drag selects nothing on the page, from its start to its end.
        document.documentElement.dataset.cardDrag = "";
        window.getSelection()?.removeAllRanges();
      }
      const elapsed = moved.timeStamp - press.t;
      if (elapsed > 0) press.v = 0.6 * ((dy - press.dy) / elapsed) + 0.4 * press.v;
      press.dy = dy;
      press.t = moved.timeStamp;
      node.style.transform = drawn(dy);
      deck.current?.style.setProperty(
        "--p",
        String(Math.min(1, Math.abs(dy) / (node.offsetHeight * 0.6))),
      );
    };
    const end = (ended: globalThis.PointerEvent) => {
      if (ended.pointerId !== press.id) return;
      stop();
      const node = top.current;
      if (!press.on || !node) return;
      dragged.current = true;
      delete node.dataset.dragging;
      deck.current?.removeAttribute("data-instant");
      const far = Math.abs(press.dy) > Math.min(DRAG_AWAY, node.offsetHeight * 0.3);
      // The speed of the last moves, if they were recent: a drag held still is not a flick.
      const speed = ended.timeStamp - press.t < 80 ? press.v : 0;
      const flick = Math.abs(speed) > FLICK_SPEED && Math.sign(speed) === Math.sign(press.dy);
      node.style.transform = "";
      if (ended.type === "pointerup" && (far || flick)) {
        latest.current?.away(press.dy < 0 ? -1 : 1, press.dy, Math.abs(speed));
        return;
      }
      // Let go too soon: the card and the deck go back.
      latest.current?.lift(0, 260);
      node.animate([{ transform: drawn(press.dy) }, { transform: "none" }], SETTLE);
    };
    function stop() {
      if (drag.current === press) drag.current = null;
      delete document.documentElement.dataset.cardDrag;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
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
  /** A card of the pile with its actions, as the open card is drawn; `ghost` for one that left. */
  const cardFor = (card: NeedsYouCard, position: number, ghost = false) => (
    <AgentCard
      projectId={projectId}
      card={card}
      size={size}
      nav={cardNav(position)}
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
          ? (dismissed, action) => {
              onDismiss(dismissed, action);
              focusAfterRemoval(stack.current, dismissed.id);
            }
          : undefined
      }
      linked={linkedId === card.id}
      onReply={onReply}
      dismissError={dismissErrors?.[card.id]}
      revision={revisionFor?.(card)}
      ghost={ghost}
    />
  );
  // In the floating agent Previous and Next are in the open card's first line. It stands on the
  // bottom of the window, so a card of another height would move them: every card of the pile
  // takes the height of the tallest one, and they keep their place.
  const cardNav = (position: number) =>
    bare && count > 1 ? (
      <PileNav
        at={position}
        count={count}
        onPrevious={previous}
        onNext={next}
        short
        className="-my-1.5 -mr-1.5"
      />
    ) : undefined;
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
          bare && "sr-only",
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
          {waiting === 0 ? "Suggested setup" : compact ? title : `${title}: ${waiting} waiting`}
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
        {compact && waiting > 0 ? (
          <Badge tone="accent" className="tabular-nums">
            {waiting} waiting
          </Badge>
        ) : null}
        {count > 1 && !bare ? (
          <PileNav at={at} count={count} onPrevious={previous} onNext={next} className="ml-auto" />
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
      {condensed ? null : bare ? (
        <HudDeck
          cards={cards}
          at={at}
          shift={toastsInFront}
          renderCard={cardFor}
          onGo={go}
          onNext={next}
          onShowCard={onShowCard}
        />
      ) : (
        <div
          ref={deck}
          className={cn("relative isolate", swipeable && "touch-pan-x")}
          style={{ marginBottom: behind.length * stepPx }}
          data-deck={swipeable ? "" : undefined}
          onPointerDown={onPointerDown}
          onClickCapture={onClickCapture}
        >
          <div
            key={open.id}
            ref={top}
            className={cn("relative", swipeable ? "touch-pan-x" : "card-stack-enter")}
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
                  {/* With the open card's own actions, so nothing changes when it takes its place. */}
                  <AgentCard
                    projectId={projectId}
                    card={card}
                    size={size}
                    onAct={onAct}
                    onDismiss={onDismiss}
                    onReply={onReply}
                    dismissError={dismissErrors?.[card.id]}
                    revision={revisionFor?.(card)}
                  />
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

/** The open card moved up or down by a drag, a little smaller the further it goes. */
function drawn(y: number): string {
  return `translateY(${y}px) scale(${1 - Math.min(0.06, Math.abs(y) / 4000)})`;
}

/**
 * After an action on a card (Accept, Ok, Not now, Dismiss): when the card left the stack, the
 * focus goes to the card that took its place, or to the heading (the empty state's, or the page's
 * own) when none is left. A card that stayed keeps the focus where it is. The list is drawn again
 * a moment after the action, so it looks for a few frames, also when the stack itself is gone by
 * then.
 */
/**
 * The floating agent's pile. Each card has a place (0 in front), and the place alone says where it
 * stands: a step higher and smaller for each place back, its words shown only in front. A change of
 * places moves every card from where it is to its new place, so a press that comes before the last
 * move ends takes it on from there. The toasts take the first places when they come (`shift`): the
 * open card steps back, dimmed, and a press on it closes them. A card that leaves (accepted, put
 * off, dismissed) fades out on its way down while the others step forward; one that comes (Undo)
 * comes in. All the cards lie in one cell, so the pile is as tall as its tallest card and the
 * arrows in the front card's line keep their place. A drag up or down sends the front card back.
 */
function HudDeck({
  cards,
  at,
  shift,
  renderCard,
  onGo,
  onNext,
  onShowCard,
}: {
  cards: readonly NeedsYouCard[];
  at: number;
  shift: number;
  renderCard: (card: NeedsYouCard, position: number, ghost?: boolean) => ReactNode;
  onGo: (position: number) => void;
  onNext: () => void;
  onShowCard?: () => void;
}) {
  const count = cards.length;
  // The drawn cards in the list's order, so a change of places never moves one in the page.
  const drawn = Array.from({ length: Math.min(count, HUD_CARDS) }, (_, index) => {
    const position = (at + index) % count;
    return { index, position, card: cards[position] as NeedsYouCard };
  }).sort((a, b) => a.position - b.position);
  // The cards that left, drawn a moment longer where they were, on their way out.
  const [leaving, setLeaving] = useState<{ card: NeedsYouCard; place: number }[]>([]);
  const places = useRef(new Map<string, { card: NeedsYouCard; place: number }>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const deck = useRef<HTMLDivElement>(null);
  // The places before this render, to tell a move to the next card or the last one from the rest.
  const before = useRef<{ at: number; key: string; shift: number } | null>(null);
  // A drag that sent its card away: where the card was let go.
  const letGo = useRef<{ id: string; y: number } | null>(null);
  useLayoutEffect(() => {
    const key = cards.map((card) => card.id).join();
    const last = before.current;
    before.current = { at, key, shift };
    if (!last || last.key !== key || last.shift !== shift || cards.length < 2) return;
    const step = (at - last.at + cards.length) % cards.length;
    if (step === 1) toss(deck.current, letGo, (cards[last.at] as NeedsYouCard).id, "away");
    else if (step === cards.length - 1)
      toss(deck.current, letGo, (cards[at] as NeedsYouCard).id, "back");
  }, [cards, at, shift]);
  useLayoutEffect(() => {
    const now = new Map<string, { card: NeedsYouCard; place: number }>();
    for (let index = 0; index < Math.min(cards.length, HUD_CARDS); index++) {
      const card = cards[(at + index) % cards.length] as NeedsYouCard;
      now.set(card.id, { card, place: index + shift });
    }
    const gone = [...places.current.values()].filter(
      ({ card, place }) => !now.has(card.id) && place < PILE_SHOWN,
    );
    places.current = now;
    if (gone.length === 0) return;
    setLeaving((current) => [...current, ...gone]);
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setLeaving((current) => current.filter((item) => !gone.includes(item)));
    }, LEAVE_MS);
    timers.current.add(timer);
  }, [cards, at, shift]);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
    };
  }, []);
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || count < 2 || shift > 0) return;
    if ((event.target as Element).closest(CONTROLS)) return;
    const node = event.currentTarget;
    // The deck follows the drag a little: the card under the dragged one starts to come up.
    const deckNode = node.parentElement;
    const press = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dy: 0,
      t: event.timeStamp,
      v: 0,
      on: false,
    };
    const move = (moved: globalThis.PointerEvent) => {
      if (moved.pointerId !== press.id) return;
      const dy = moved.clientY - press.y;
      if (!press.on) {
        if (Math.abs(dy) < DRAG_START) return;
        // Across is a selection: not a drag.
        if (Math.abs(moved.clientX - press.x) > Math.abs(dy)) return stop();
        press.on = true;
        node.dataset.dragging = "";
        if (deckNode) deckNode.dataset.dragging = "";
        document.documentElement.dataset.cardDrag = "";
        window.getSelection()?.removeAllRanges();
      }
      const elapsed = moved.timeStamp - press.t;
      if (elapsed > 0) press.v = 0.6 * ((dy - press.dy) / elapsed) + 0.4 * press.v;
      press.dy = dy;
      press.t = moved.timeStamp;
      node.style.translate = `0 ${dy}px`;
      // Held further from its place, it is further back: a little smaller, as the old pile's was.
      node.style.scale = String(1 - Math.min(0.06, Math.abs(dy) / 4000));
      // The card under it only starts to come up, a quarter of its way at most, slower as the drag
      // goes on: the rest of its way is the release's.
      const pulled = Math.min(Math.abs(dy) / (DRAG_AWAY * 2), 1);
      deckNode?.style.setProperty("--reveal", String(REVEAL_MAX * (1 - (1 - pulled) ** 2)));
    };
    const end = (ended: globalThis.PointerEvent) => {
      if (ended.pointerId !== press.id) return;
      stop();
      if (!press.on) return;
      delete node.dataset.dragging;
      if (deckNode) delete deckNode.dataset.dragging;
      deckNode?.style.removeProperty("--reveal");
      // From where the drag left it, back to its place or to the back of the pile.
      node.style.translate = "";
      node.style.scale = "";
      const speed = ended.timeStamp - press.t < 80 ? press.v : 0;
      const flick = Math.abs(speed) > FLICK_SPEED && Math.sign(speed) === Math.sign(press.dy);
      if (ended.type === "pointerup" && (Math.abs(press.dy) > DRAG_AWAY || flick)) {
        // It goes on from where it was let go.
        letGo.current = { id: node.dataset.cardId ?? "", y: press.dy };
        onNext();
      }
    };
    function stop() {
      delete document.documentElement.dataset.cardDrag;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  return (
    <div
      ref={deck}
      className="relative isolate grid grid-cols-[minmax(0,1fr)]"
      style={
        {
          marginTop: (Math.min(PILE_SHOWN, count) - 1) * PILE_STEP_PX,
          "--pile-step": `${PILE_STEP_PX}px`,
          "--pile-scale": PILE_SCALE,
        } as CSSProperties
      }
      data-hud-deck=""
    >
      {drawn.map(({ index, position, card }) => {
        const place = index + shift;
        const front = place === 0;
        return (
          <div
            key={card.id}
            className={cn(
              "relative flex flex-col [grid-area:1/1] *:flex-1",
              front && "touch-pan-x",
            )}
            style={
              {
                "--place": place,
                zIndex: 100 - place,
              } as CSSProperties
            }
            data-hud-card=""
            data-card-id={card.id}
            data-front={front ? "" : undefined}
            data-open={index === 0 ? "" : undefined}
            onPointerDown={front ? onPointerDown : undefined}
          >
            <div inert={!front} className="flex flex-col *:flex-1">
              {renderCard(card, position)}
            </div>
            {!front && place < PILE_SHOWN ? (
              // Behind the toasts the open card comes back with a press; another card comes forward.
              <button
                type="button"
                aria-label={
                  index === 0 ? `Back to the card ${card.title}` : `Show the card ${card.title}`
                }
                className="absolute inset-0 z-10 cursor-pointer rounded-2xl outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                onClick={(event) => {
                  if (shift > 0) onShowCard?.();
                  else onGo(position);
                  // The press's button goes with the move: the focus goes to the card it brought.
                  const wrapper = event.currentTarget.parentElement;
                  requestAnimationFrame(() =>
                    wrapper
                      ?.querySelector<HTMLElement>("[data-card]")
                      ?.focus({ preventScroll: true }),
                  );
                }}
              />
            ) : null}
          </div>
        );
      })}
      {leaving.map(({ card, place }) => (
        <div
          key={`left-${card.id}`}
          inert
          className="pointer-events-none absolute inset-0 flex flex-col *:flex-1"
          style={{ "--place": place, zIndex: 101 - place } as CSSProperties}
          data-hud-card=""
          data-front={place === 0 ? "" : undefined}
          data-open=""
          data-leaving=""
        >
          <div className="flex flex-col *:flex-1">{renderCard(card, 0, true)}</div>
        </div>
      ))}
    </div>
  );
}

/**
 * A card of the floating agent's pile goes out of the pile's way, then under the others to the back
 * (`away`; one a drag let go is out of the way already: it goes under them at once); or out from
 * under it, then to the front (`back`). It never fades: the back of the pile is under its third card. Its place moves it meanwhile; this is
 * the way it takes. Each card has its own, so presses as fast as they come each send one.
 */
function toss(
  deck: HTMLElement | null,
  letGo: { current: { id: string; y: number } | null },
  id: string,
  kind: "away" | "back",
) {
  const node = deck?.querySelector<HTMLElement>(
    `:scope > [data-hud-card][data-card-id="${CSS.escape(id)}"]`,
  );
  if (!node || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const from = letGo.current?.id === id ? letGo.current.y : 0;
  letGo.current = null;
  for (const motion of node.getAnimations()) if (motion.id === THROW) motion.cancel();
  // Where it stands in the end: under the cards before it.
  const under = Number(node.style.zIndex) || 0;
  const ease = "cubic-bezier(0.32, 0.72, 0, 1)";
  if (kind === "away" && from !== 0) {
    // Let go out of the pile's way: it is behind the others at once, and goes to its place from
    // where the hand left it.
    node.animate(
      [
        { translate: `0 ${from}px`, zIndex: under },
        { translate: "0 0", zIndex: under },
      ],
      { id: THROW, duration: THROW_MS, easing: ease },
    );
    return;
  }
  // Up, out of the pile's top.
  const out = -(node.offsetHeight * 0.35 + 24);
  const over = 150;
  node.animate(
    kind === "away"
      ? [
          // Out, slowing to a stop at the top: each phase has its curve, so the way out is not
          // spent in the first frames of one curve over the whole move.
          { translate: "0 0", zIndex: over, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
          { translate: `0 ${out}px`, zIndex: over, offset: 0.45 },
          // Then under the others, and down to its place.
          {
            translate: `0 ${out}px`,
            zIndex: under,
            offset: 0.46,
            easing: "cubic-bezier(0.65, 0, 0.35, 1)",
          },
          { translate: "0 0", zIndex: under },
        ]
      : [
          { translate: "0 0", zIndex: 0 },
          { translate: `0 ${out}px`, zIndex: 0, offset: 0.5 },
          { translate: `0 ${out}px`, zIndex: over, offset: 0.51 },
          { translate: "0 0", zIndex: over },
        ],
    kind === "away"
      ? { id: THROW, duration: AWAY_MS, easing: "linear" }
      : { id: THROW, duration: THROW_MS, easing: ease },
  );
}

function focusAfterRemoval(stack: HTMLElement | null, cardId: string, framesLeft = FOCUS_FRAMES) {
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

/** Previous and Next, and where the open card is in the pile. `short`: "2/5", in a card's line. */
function PileNav({
  at,
  count,
  onPrevious,
  onNext,
  short = false,
  className,
}: {
  at: number;
  count: number;
  onPrevious: () => void;
  onNext: () => void;
  short?: boolean;
  className?: string;
}) {
  return (
    <nav className={cn("flex items-center gap-0.5", className)} aria-label="Cards">
      <IconButton
        label="Previous card"
        size="icon-sm"
        className="rounded-full"
        icon={<ChevronLeft aria-hidden />}
        onClick={onPrevious}
      />
      <span
        className="px-0.5 text-xs whitespace-nowrap text-fg-subtle tabular-nums"
        aria-live="polite"
      >
        {short ? (
          <>
            <span className="sr-only">
              {at + 1} of {count}
            </span>
            <span aria-hidden>
              {at + 1}/{count}
            </span>
          </>
        ) : (
          `${at + 1} of ${count}`
        )}
      </span>
      <IconButton
        label="Next card"
        size="icon-sm"
        className="rounded-full"
        icon={<ChevronRight aria-hidden />}
        onClick={onNext}
      />
    </nav>
  );
}

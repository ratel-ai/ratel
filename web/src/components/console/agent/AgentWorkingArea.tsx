"use client";

import { cn } from "@ratel/design-system/cn";
import type { Ref } from "react";
import { dockLead } from "@/lib/views/agent-widget/minimize";
import type { CardTopic } from "@/lib/views/home/card-topic";
import { cardTopic } from "@/lib/views/home/card-topic";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { TOPIC_TINT, TopicTag } from "./AgentCardTopic";
import { useCardLook, usePaperOf } from "./CardLook";

/**
 * What the agent works on in the background, in the Overview's panel: a tray that belongs to the
 * pile of cards, under it and above the text box. One mini card per work, on the surface and in
 * the tint of its card: the card's tag, its title and the first words of the reply, with a light
 * that runs over it while the agent works. A question asked in the background (no card) is a mini
 * card with its words. A card becomes its mini card here when its reply is sent, and the card
 * again, back on the pile, when the agent is done (`AgentCardMinimize`). The tray takes no room
 * when nothing works; its height opens and closes, so nothing jumps. While it is docked (the
 * member scrolled it away, `useWorkDock`) the floating agent's pill shows the work, and the tray
 * is not drawn.
 */

/** One background work: a reply to a card, or a question with no card. */
export type WorkItem = {
  threadId: string;
  /** The card a reply answered; null for a question. */
  card: NeedsYouCard | null;
  /** The reply, or the question. */
  text: string;
  /** The run's latest step. */
  status: string | null;
};

/** The working area, the place of its next mini card, and a mini card by its thread. */
export const WORK_AREA = "data-agent-work-area";
export const WORK_SLOT = "data-work-slot";
export const WORK_ITEM = "data-work-item";

/** A mini card's row: 36 px high. A card that becomes its mini card draws the same row. */
export const MINI_CARD_ROW = "flex h-9 min-w-0 items-center gap-2 pr-3.5 pl-2.5";

/** A question asked in the background: no card, so no topic of its own. */
const QUESTION: CardTopic = { id: "answer", label: "Question", icon: "message", tone: "accent" };
const QUESTION_PAPER = "cream";

export function AgentWorkingArea({
  items,
  open,
  docked,
  ref,
}: {
  items: readonly WorkItem[];
  /** Work runs, or a card is on its way here: the tray has its room. */
  open: boolean;
  /** The pill shows the work instead. */
  docked: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      className={cn(
        "grid transition-[grid-template-rows] duration-200 ease-enter motion-reduce:transition-none",
        open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        docked && "opacity-0",
      )}
      aria-hidden={docked || undefined}
      data-docked={docked || undefined}
      {...{ [WORK_AREA]: "" }}
    >
      {/* The room around the row is for the mini cards' shadows: the clip is for the closed tray. */}
      <div className="-mx-2 min-h-0 overflow-hidden">
        <section
          aria-label="The agent works on"
          aria-live="polite"
          className="flex w-fit max-w-full flex-wrap items-center gap-2 px-2 pt-1 pb-4"
        >
          {/* An open tray with no mini card has one on its way in or out: the count stays, so the
              place of the next mini card does not move when the card arrives. */}
          <p className="text-xs text-fg-muted tabular-nums">
            Working on {Math.max(items.length, 1)}
          </p>
          {items.map((item) => (
            <div
              key={item.threadId}
              className={cn(
                "surface-lifted work-sheen max-w-full",
                MINI_CARD_ROW,
                TOPIC_TINT[(item.card ? cardTopic(item.card) : QUESTION).tone],
              )}
              // A mini card: a short shadow, round ends, no rise.
              data-mini
              data-pile
              title={item.status ?? "Starting…"}
              {...{ [WORK_ITEM]: item.threadId }}
            >
              <MiniCardContent card={item.card} text={item.text} />
              <span className="sr-only">: the agent works on it</span>
            </div>
          ))}
          {/* Where the next mini card goes: a card on its way here ends on this spot. */}
          <span aria-hidden className="h-9 w-0" {...{ [WORK_SLOT]: "" }} />
        </section>
      </div>
    </div>
  );
}

/** What a mini card says: the card's tag and title, then the first words of the reply. */
export function MiniCardContent({ card, text }: { card: NeedsYouCard | null; text: string }) {
  const deck = useCardLook() === "deck";
  const paperOf = usePaperOf();
  return (
    <>
      <TopicTag
        topic={card ? cardTopic(card) : QUESTION}
        paper={card ? paperOf(card) : deck ? QUESTION_PAPER : undefined}
      />
      {card ? (
        <span className="max-w-64 min-w-0 truncate text-ui font-medium text-fg" data-mini-title>
          {card.title}
        </span>
      ) : null}
      <span className="max-w-56 min-w-0 truncate text-ui text-fg-muted">{text}</span>
    </>
  );
}

/**
 * Whether the working area shows the work now: on the page, not docked, and still under the line
 * where it hands the work to the pill (`dockLead`).
 */
export function trayInView(area: HTMLElement): boolean {
  if (area.hasAttribute("data-docked")) return false;
  const { top } = area.getBoundingClientRect();
  return top >= dockLead(top + window.scrollY) && top < window.innerHeight;
}

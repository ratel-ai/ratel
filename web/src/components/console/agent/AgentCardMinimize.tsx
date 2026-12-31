"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { cn } from "@ratel/design-system/cn";
import { paperStyle } from "@ratel/design-system/paper";
import { SplitCardText, SplitCardTitle } from "@ratel/design-system/split-card";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type Box, restingBox } from "@/lib/views/agent-widget/box";
import {
  type MinimizeFrame,
  type MinimizeParts,
  minimizePlan,
} from "@/lib/views/agent-widget/minimize";
import { hasPicture } from "@/lib/views/home/card-paper";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { CardTopicLine } from "./AgentCard";
import {
  MINI_CARD_ROW,
  MiniCardContent,
  trayInView,
  WORK_AREA,
  WORK_ITEM,
  WORK_SLOT,
} from "./AgentWorkingArea";
import { useCardLook, usePaperOf } from "./CardLook";

/**
 * A card that goes to the background with the member's reply, and comes back when the agent is
 * done: one effect, from every place and for both ways. A copy of the card takes the card's place
 * and becomes its mini card (`minimizePlan`): it is cut down to the part around its tag while that
 * part moves to where the page shows the agent's background work, a mini card's place in the
 * Overview's working area or the floating agent's pill. Then `onDone` runs and the work shows
 * there. The way back (`back`) is the same, backwards, from the spot to the card in the stack,
 * which shows when the copy has arrived. A copy that goes to or from the page moves with the
 * page's scroll; when the member scrolls the working area away while a card is on its way to it,
 * the copy fades and the pill takes the work. Only the transform, the opacity and the clip path
 * change, once, for about half a second; with reduced motion the copy stays in place and fades.
 * The copy takes no press and is not read aloud.
 */

/** Where the page shows background work: a mini card's place in the tray, or the pill. */
export type WorkSpot = { box: Box; kind: "tray" | "pill" };

/** A card on its way: the card, the reply, where the card is and where the work shows. */
export type CardMinimizePath = {
  card: NeedsYouCard;
  text: string;
  /** The card's box on the screen. Null on the way back: read from the stack once it is drawn. */
  cardBox: Box | null;
  /** The compact card of the floating agent; else the large one of the Overview. */
  compact: boolean;
  /** Null when the page shows the work nowhere. */
  spot: WorkSpot | null;
  /** The way back: from the spot to the card. */
  back: boolean;
};

/** The pill of the floating agent: it shows the background work wherever the working area does not. */
export const WORK_TARGET = "data-agent-work-target";
/** The HUD's box, open in the pill's place. */
export const HUD_BOX = "data-agent-hud-box";
/** A chip over the HUD's box for a thread at work; its value is the thread's id. */
export const HUD_WORK = "data-agent-hud-work";
/** About as wide and high as a chip over the HUD's box. */
const CHIP = { width: 220, height: 32, gap: 6, below: 8 };

const FADE_MS = 300;
/** The fade of a copy whose way ends early: the member scrolled its place away. */
const GIVE_UP_MS = 140;
/** The card's own space around its message, in px, by size: the copy has the same. */
const PAD = {
  deck: { large: { x: 28, y: 20 }, compact: { x: 20, y: 14 } },
  plain: { large: { x: 28, y: 24 }, compact: { x: 20, y: 16 } },
};
/** From the first line of a large card to its title, with a picture between them and without. */
const TITLE_UNDER = { picture: 162, words: 28, plain: 8 };
/** In the floating agent a picture stands beside the words of a card that is this wide (`HudCard`). */
const BESIDE = { from: 480, words: 220 };
/** The width of the message of a large card: the evidence beside it stays out of the copy. */
const MESSAGE = 460;
/** The mini card's own space around its tag, in px. */
const MINI_PAD = { x: 10, y: 8 };

export function AgentCardMinimize({
  path,
  onDone,
}: {
  path: CardMinimizePath;
  onDone: () => void;
}) {
  const copy = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const { card, text, spot, back } = path;
  const look = useCardLook();
  const color = usePaperOf()(card);
  const paper = color && paperStyle(color);
  const [box, setBox] = useState<Box | null>(path.cardBox);
  const [compact, setCompact] = useState(path.compact);
  // The card in the stack, hidden while its copy is on the way back to it.
  const hidden = useRef<HTMLElement | null>(null);

  // The way back: the card is in the stack again. Its box is where the copy goes.
  useLayoutEffect(() => {
    if (!back) return;
    const target = cardOnScreen(card.id);
    if (!target) {
      done.current();
      return;
    }
    hidden.current = target;
    target.style.visibility = "hidden";
    setBox(target.getBoundingClientRect());
    setCompact(isCompact(target));
    return () => {
      target.style.visibility = "";
    };
  }, [back, card.id]);

  useEffect(() => {
    const node = copy.current;
    if (!box) return;
    if (!node || typeof node.animate !== "function") {
      done.current();
      return;
    }
    // Read at the start, once: the copy never starts over.
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches || !spot;
    const direction = back ? "reverse" : "normal";
    let animations: Animation[] = [];
    if (still) {
      animations.push(
        node.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: FADE_MS,
          easing: "ease-out",
          direction,
          // The copy stays as it ends until it is taken away.
          fill: "both",
        }),
      );
    } else {
      const plan = minimizePlan(box, spot.box, measure(node, PAD[look].large), spot.kind);
      const timing = {
        duration: plan.duration,
        easing: plan.easing,
        direction,
        fill: "both",
      } as const;
      const play = (part: string, frames: MinimizeFrame[]) => {
        const element = part === "copy" ? node : node.querySelector(`[data-part="${part}"]`);
        if (element) animations.push(element.animate(frames as Keyframe[], timing));
      };
      play("copy", plan.copy);
      play("title", plan.title);
      play("body", plan.body);
      play("full", plan.full);
      play("mini", plan.mini);
    }
    let over = false;
    const finish = () => {
      if (over) return;
      over = true;
      if (hidden.current) hidden.current.style.visibility = "";
      done.current();
    };
    const lead = animations[0];
    lead?.addEventListener("finish", finish);

    // A copy with an end on the page moves with the page. A copy on its way to the working area
    // that the member scrolls away gives up: it fades, and the pill takes the work.
    const startY = window.scrollY;
    const onPage = back ? !hidden.current?.closest("[data-floating-agent]") : spot?.kind === "tray";
    const onScroll = () => {
      if (!onPage || over) return;
      node.style.translate = `0 ${startY - window.scrollY}px`;
      const area = document.querySelector<HTMLElement>(`[${WORK_AREA}]`);
      if (back || still || (area && trayInView(area))) return;
      for (const animation of animations) animation.pause();
      const fade = node.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: GIVE_UP_MS,
        fill: "forwards",
      });
      animations = [...animations, fade];
      fade.addEventListener("finish", finish);
      document.removeEventListener("scroll", onScroll, { capture: true });
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      lead?.removeEventListener("finish", finish);
      for (const animation of animations) animation.cancel();
    };
  }, [box, spot, back, look]);

  if (!box) return null;
  const isBeside =
    look === "deck" && compact && box.width >= BESIDE.from && (card.setup || hasPicture(card));
  const pad = isBeside
    ? { ...PAD.deck.compact, x: BESIDE.words }
    : PAD[look][compact ? "compact" : "large"];
  const under = !paper
    ? TITLE_UNDER.plain
    : hasPicture(card)
      ? TITLE_UNDER.picture
      : TITLE_UNDER.words;
  return createPortal(
    <div
      ref={copy}
      aria-hidden
      className={cn(
        "surface-split pointer-events-none fixed isolate z-toast overflow-hidden will-change-transform",
      )}
      data-card-minimize={card.id}
      style={{
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
        padding: `${pad.y}px ${PAD[look][compact ? "compact" : "large"].x}px ${pad.y}px ${pad.x}px`,
      }}
    >
      <div
        className="flex flex-col"
        style={compact ? undefined : { maxWidth: MESSAGE - 2 * pad.x }}
        data-part="full"
      >
        {paper ? (
          // The card's paper: the mini card has none, so it goes with the card's own words.
          <span
            className="absolute inset-y-0 left-0 -z-1"
            style={{ ...paper, width: compact ? "100%" : MESSAGE }}
          />
        ) : compact ? null : (
          <p className="mb-5 flex h-7 items-center gap-2 text-ui font-medium text-fg">
            <BadgerMark className="h-3 w-auto shrink-0 text-brand-cream" />
            Ratel agent
          </p>
        )}
        <div className={cn("flex items-center", (paper || compact) && "h-7")} style={paper}>
          <CardTopicLine card={card} />
        </div>
        <SplitCardTitle
          compact={compact}
          className={cn(
            "w-fit origin-left",
            compact ? (paper ? "mt-2.5" : "mt-1.5") : "text-[26px] leading-8",
          )}
          style={{
            color: paper?.color,
            ...(compact ? {} : { marginTop: under }),
          }}
          data-part="title"
        >
          {card.title}
        </SplitCardTitle>
      </div>
      <div
        className={cn("flex min-h-0 flex-col gap-2", paper ? "mt-2.5" : "mt-3")}
        style={{
          ...paper,
          backgroundColor: undefined,
          ...(compact ? {} : { maxWidth: MESSAGE - 2 * pad.x }),
        }}
        data-part="body"
      >
        <SplitCardText compact={compact}>{card.summary}</SplitCardText>
        {text ? (
          <p className="ml-auto line-clamp-2 max-w-[70%] rounded-2xl rounded-br-md bg-accent-subtle px-3 py-1.5 text-ui whitespace-pre-line text-fg">
            {text}
          </p>
        ) : null}
      </div>
      {/* The mini card's row, where the card's tag is: it takes the tag's and the title's place. */}
      <div
        className={cn(MINI_CARD_ROW, "absolute w-max opacity-0")}
        style={{ left: pad.x - MINI_PAD.x, top: pad.y - MINI_PAD.y }}
        data-part="mini"
      >
        <MiniCardContent card={card} text={text} />
      </div>
    </div>,
    document.body,
  );
}

/**
 * Where the page shows background work now, for the card of `threadId`: its mini card in the
 * Overview's working area when it is drawn, else the place of the next mini card there, else
 * (the area is scrolled away, or the page has none) the pill, measured where it rests. Null when
 * the page shows the work nowhere.
 */
export function workSpot(threadId: string): WorkSpot | null {
  const area = document.querySelector<HTMLElement>(`[${WORK_AREA}]`);
  if (area && trayInView(area)) {
    const place =
      area.querySelector(`[${WORK_ITEM}="${threadId}"]`) ?? area.querySelector(`[${WORK_SLOT}]`);
    // The place's corner: the mini card is as wide as it is drawn, and 36 px high.
    if (place) return { box: restingBox(place.getBoundingClientRect(), "none"), kind: "tray" };
  }
  const pill = document.querySelector<HTMLElement>(`[${WORK_TARGET}]`);
  if (!pill) return null;
  // The HUD's box is open in the pill's place: the work shows as a chip over the box.
  if (pill.hidden) {
    // The small chat is open in its place: no spot, the card only fades.
    const chip = hudChip(threadId);
    return chip ? { box: chip, kind: "pill" } : null;
  }
  // A widget that was hidden is on its way in: the pill is measured where it will rest.
  const widget = pill.closest("[data-floating-agent]");
  return {
    box: restingBox(
      pill.getBoundingClientRect(),
      widget ? getComputedStyle(widget).translate : "none",
    ),
    kind: "pill",
  };
}

/**
 * The chip of a thread over the HUD's box, or where its chip will show: after the last chip, or
 * just over the box when no work shows yet.
 */
function hudChip(threadId: string): Box | null {
  const own = document.querySelector(`[${HUD_WORK}="${threadId}"]`);
  if (own) return restingBox(own.getBoundingClientRect(), "none");
  const box = document.querySelector(`[${HUD_BOX}]`);
  if (!box) return null;
  const room = box.getBoundingClientRect();
  const chips = box.querySelectorAll(`[${HUD_WORK}]`);
  const last = chips[chips.length - 1]?.getBoundingClientRect();
  if (last && last.right + CHIP.gap + CHIP.width <= room.right) {
    return { left: last.right + CHIP.gap, top: last.top, width: CHIP.width, height: last.height };
  }
  return {
    left: room.left,
    top: room.top - CHIP.below - CHIP.height,
    width: CHIP.width,
    height: CHIP.height,
  };
}

/** Whether a card is the compact one of the floating agent's stack. */
export function isCompact(card: Element): boolean {
  return card.closest("[data-card-stack]")?.getAttribute("data-card-stack") === "compact";
}

/** The card as the member sees it now: the one of the stack that is on the screen. */
function cardOnScreen(cardId: string): HTMLElement | null {
  const drawn = [...document.querySelectorAll<HTMLElement>(`[data-card="${cardId}"]`)];
  return (
    drawn.find((element) => {
      const { top, bottom, height } = element.getBoundingClientRect();
      return height > 0 && bottom > 0 && top < window.innerHeight;
    }) ?? null
  );
}

/** What the plan needs to know of the copy's parts, as they are drawn. */
function measure(copy: HTMLElement, pad: MinimizeParts["head"]): MinimizeParts {
  const own = copy.getBoundingClientRect();
  const tag = copy.querySelector('[data-part="full"] [data-card-topic]');
  const title = copy.querySelector('[data-part="title"]');
  const mini = copy.querySelector('[data-part="mini"]');
  const miniTitle = mini?.querySelector("[data-mini-title]");
  if (!tag || !title || !mini) {
    return {
      head: pad,
      titleShift: { x: 0, y: 0 },
      titleScale: 1,
      titleCut: 0,
      miniWidth: own.width,
    };
  }
  const tagBox = tag.getBoundingClientRect();
  const titleBox = title.getBoundingClientRect();
  const size = (element: Element) => Number.parseFloat(getComputedStyle(element).fontSize);
  const titleScale = miniTitle ? size(miniTitle) / size(title) : 1;
  const miniTitleWidth = miniTitle?.getBoundingClientRect().width ?? titleBox.width;
  return {
    head: { x: tagBox.left - own.left, y: tagBox.top - own.top },
    // Beside the tag, on its line: the title turns about the middle of its left edge.
    titleShift: {
      x: Math.round(tagBox.right + 8 - titleBox.left),
      y: Math.round(tagBox.top + tagBox.height / 2 - (titleBox.top + titleBox.height / 2)),
    },
    titleScale,
    titleCut: Math.max(0, Math.round(titleBox.width - miniTitleWidth / titleScale)),
    miniWidth: Math.round(mini.getBoundingClientRect().width),
  };
}

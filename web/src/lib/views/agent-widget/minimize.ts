import type { Box } from "./box";

/**
 * How a card becomes its mini card when a reply sends it to the background, and how the mini card
 * becomes the card again when the agent is done (the same plan, backwards). There is no flight:
 * the card is cut down to the part around its tag, as large as the mini card, and that part moves
 * onto the mini card's place in the working area, or onto the floating agent's pill. Nothing of
 * the surface is scaled. The title goes up beside the tag and gets as small as the mini card's
 * text; it is cut to the length of the mini card's title; then the card's own tag and title change places with the mini card's row, drawn in the
 * same spot, so the real mini card takes over with no jump. The body fades early. Plain
 * keyframes of `transform`, `opacity` and `clipPath`; the component plays them.
 */

export type MinimizeFrame = {
  offset?: number;
  transform?: string;
  opacity?: number;
  clipPath?: string;
};

/** What the component measured on the copy of the card. */
export type MinimizeParts = {
  /** Where the tag is in the card, from its top left corner. */
  head: { x: number; y: number };
  /** The move that puts the title beside the tag, on its line. */
  titleShift: { x: number; y: number };
  /** The mini card's text size over the card's title size. */
  titleScale: number;
  /** How much of the title's end the mini card does not show, in the title's own px. */
  titleCut: number;
  /** How wide the mini card is drawn. */
  miniWidth: number;
};

export type MinimizePlan = {
  /** 350 to 600 ms. */
  duration: number;
  easing: string;
  /** The card's surface: the cut and the move. */
  copy: MinimizeFrame[];
  /** The card's title, about the middle of its left edge, cut to the mini card's length. */
  title: MinimizeFrame[];
  /** The summary and the reply's bubble. */
  body: MinimizeFrame[];
  /** The card's own tag and title. */
  full: MinimizeFrame[];
  /** The mini card's row, drawn over them. */
  mini: MinimizeFrame[];
};

/** The mini card's own space around its tag, in px. */
const MINI_PAD = { x: 10, y: 8 };
/** The top bar's height, and how far under the top of the page the dock starts at most, in px. */
const TOP_BAR = 64;
const DOCK_LEAD = 160;
/** The room a tray that rests high keeps to be whole at the top of the page, in px. */
const DOCK_SLACK = 24;
/** When the card's tag and title start and end their swap with the mini card's row. */
const SWAP = { from: 0.55, to: 0.85 };

/**
 * `card`: the card's box. `spot`: where it goes. `into`: the working area's tray (the mini card
 * that takes the copy's place looks the same, so the copy never fades and is as wide as that mini
 * card) or the pill (the copy is cut to the pill's size and fades as the pill takes over).
 */
export function minimizePlan(
  card: Box,
  spot: Box,
  parts: MinimizeParts,
  into: "tray" | "pill",
): MinimizePlan {
  const left = parts.head.x - MINI_PAD.x;
  const top = parts.head.y - MINI_PAD.y;
  const width = into === "tray" ? parts.miniWidth : spot.width;
  const cut = `inset(${top}px ${card.width - left - width}px ${card.height - top - spot.height}px ${left}px round 18px)`;
  const move = `translate(${spot.left - (card.left + left)}px, ${spot.top - (card.top + top)}px)`;
  const beside = `translate(${parts.titleShift.x}px, ${parts.titleShift.y}px) scale(${parts.titleScale})`;
  const short = `inset(0px ${parts.titleCut}px 0px 0px)`;
  return {
    duration: 480,
    easing: "cubic-bezier(0.3, 0, 0.1, 1)",
    copy:
      into === "tray"
        ? [
            { clipPath: "inset(0px 0px 0px 0px round 16px)", transform: "translate(0px, 0px)" },
            { clipPath: cut, transform: move },
          ]
        : [
            {
              clipPath: "inset(0px 0px 0px 0px round 16px)",
              transform: "translate(0px, 0px)",
              opacity: 1,
            },
            { offset: SWAP.to, clipPath: cut, transform: move, opacity: 1 },
            { clipPath: cut, transform: move, opacity: 0 },
          ],
    title: [
      { transform: "translate(0px, 0px) scale(1)", clipPath: "inset(0px 0px 0px 0px)" },
      { offset: 0.5, transform: beside, clipPath: short },
      { transform: beside, clipPath: short },
    ],
    body: [{ opacity: 1 }, { offset: 0.35, opacity: 0 }, { opacity: 0 }],
    full: [
      { opacity: 1 },
      { offset: SWAP.from, opacity: 1 },
      { offset: SWAP.to, opacity: 0 },
      { opacity: 0 },
    ],
    mini: [
      { opacity: 0 },
      { offset: SWAP.from, opacity: 0 },
      { offset: SWAP.to, opacity: 1 },
      { opacity: 1 },
    ],
  };
}

/**
 * How far under the top of the page the working area hands its work to the pill, for a tray that
 * rests `restTop` px down the page: while it is still in view, so the member sees the one fade and
 * the other show; never above the top bar; and never so low that the tray is docked at rest.
 */
export function dockLead(restTop: number): number {
  return Math.min(DOCK_LEAD, Math.max(TOP_BAR, restTop - DOCK_SLACK));
}

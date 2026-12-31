import { mix, smooth } from "./noise";

/** Where a picture stands in its place, and how its lines end at the edges and at the words. */

/**
 * - `card`: the full card, with words at its top and its bottom.
 * - `side`: at the left of the words, as in the floating agent.
 * - `top`: a wide band over the words.
 */
export type PlatePlace = "card" | "side" | "top";

/** The size of the place, and how much of its height belongs to the words, in CSS px. */
export type PlateFrame = {
  width: number;
  height: number;
  place: PlatePlace;
  words: { top: number; bottom: number };
  /** Places with a word of the page on the picture: no star stands there. */
  clear?: readonly Window[];
};

export type Window = { x: number; y: number; w: number; h: number };

/** How long the lines taper at each edge, and how ragged and how round that edge is. */
export type Fade = {
  top: number;
  right: number;
  bottom: number;
  left: number;
  rag: number;
  arc: number;
};

/** A place with words: the lines end before it, over `soft` px. */
export type Quiet = { from: number; to: number; soft: number; rag: number };

/** Between these widths a picture beside words becomes a picture over the full card. */
const BESIDE = 240;
const ACROSS = 400;

/**
 * The part of the place that the picture takes. A `whole` picture stands between the words at the top
 * and at the bottom. Another one starts at the top of the place, `behind` the words, or under them.
 */
export function windowOf(frame: PlateFrame, kind: "whole" | "behind" | "under"): Window {
  const { width, height, words } = frame;
  const top = kind === "behind" ? 0 : words.top;
  const foot = kind === "whole" && words.bottom > 0 ? 14 : 0;
  return { x: 0, y: top, w: width, h: Math.max(40, height - words.bottom - foot - top) };
}

/** 1 for a small picture with words at its right, 0 when it is as wide as a card. */
export const besideWords = ({ place, width }: PlateFrame) =>
  place === "side" ? smooth(ACROSS, BESIDE, width) : 0;

/** The width of the data: beside words it ends before the taper, so no value gets lost there. */
export const dataWidth = (frame: PlateFrame) => frame.width * mix(1, 0.86, besideWords(frame));

/** `own` is the fade of a plate that ends over the words. */
export function fadeOf(frame: PlateFrame, window: Window, own: Partial<Fade> = {}): Fade {
  const base = Math.min(window.w, window.h);
  const short = Math.min(26, base * 0.1);
  const inside = {
    top: window.y > 1 ? short : 0,
    right: 0,
    bottom: window.y + window.h < frame.height - 1 ? short : 0,
    left: 0,
    rag: short * 0.6,
    arc: 0,
  };
  if (frame.place !== "side") return { ...inside, ...own };
  const share = besideWords(frame);
  return {
    ...inside,
    right: mix(short, base * 0.26, share),
    rag: mix(short * 0.6, base * 0.1, share),
  };
}

export function quietOf({ height, words }: PlateFrame): Quiet[] {
  const zones: Quiet[] = [];
  // The words at the top are one low line, so the lines end close to them.
  if (words.top > 0) zones.push({ from: -80, to: words.top, soft: 20, rag: 10 });
  if (words.bottom > 0) {
    zones.push({ from: height - words.bottom, to: height + 80, soft: 40, rag: 26 });
  }
  return zones;
}

import type { CardPicture } from "../pictures/choose";
import { DISCS, fewer, type RingCase, TICKS } from "../pictures/ring";
import { besideWords, dataWidth, type PlateFrame, type Window, windowOf } from "./frame";
import { mix, smooth } from "./noise";
import { type Series, type Spot, seriesOf } from "./series";

/**
 * Where the data stands in each picture, in CSS px of the place. The plates draw on it, and the marks
 * of the page (a count, a limit, a pointer) stand on it too, so it does not load the press.
 */

export type RingPicture = Extract<CardPicture, { kind: "ring" }>;
export type HillsPicture = Extract<CardPicture, { kind: "hills" }>;

export type RingForm = {
  window: Window;
  centre: Spot;
  /** From the centre to the middle of a mark, and half the size of a mark. */
  radius: number;
  r: number;
  /** The room for the count: the radius of the circle in the dial. */
  inner: number;
  /** One for each mark: a case, or an equal share of the cases when they are many. */
  marks: readonly RingCase[];
  /** Many cases: a mark is a thin tick, not a moon. */
  isTicks: boolean;
  markAt: (index: number) => Spot & { turn: number };
  /** The mark of a case, by its place in the cases; null when there is no such case. */
  markOf: (index: number) => number | null;
};

export type SeriesForm = {
  window: Window;
  series: Series;
  /** The width of the data, from the left edge. */
  width: number;
  /** The height of zero, and how far over it the highest value can stand. */
  base: number;
  rise: number;
  limitY: number | null;
};

/** The room between a moon and the edge of the place. At the left the coral rim needs more. */
const AIR = 14;
const LEFT_AIR = 17;
/** Half the size of a mark as a share of the ring: a tick, and the largest moon. */
const TICK = 0.075;
const MOON = 0.17;

/** The ring keeps clear of the words over and under it. Beside words it stands at the left. */
export function ringForm({ cases }: Pick<RingPicture, "cases">, frame: PlateFrame): RingForm {
  const window = windowOf(frame, "whole");
  const { x, y, w, h } = window;
  const air = y > 1 ? 7 : Math.min(AIR, h * 0.056);
  const beside = besideWords(frame);
  const outer = Math.min(h / 2 - air, mix(w * 0.46, (w - LEFT_AIR - 8) / 2, beside));
  const isTicks = cases.length > DISCS;
  const marks = fewer(cases, TICKS);
  const share = isTicks
    ? TICK
    : Math.min(MOON, Math.sin(Math.PI / Math.max(3, marks.length)) * 0.9);
  const radius = outer / (1 + share);
  const r = radius * share;
  const centre = { x: x + mix(w * 0.5, LEFT_AIR + outer, beside), y: y + h / 2 };
  return {
    window,
    centre,
    radius,
    r,
    inner: radius - r - 20 * Math.min(1, outer / 120),
    marks,
    isTicks,
    markAt(index) {
      const turn = -Math.PI / 2 + (index / marks.length) * Math.PI * 2;
      return {
        x: centre.x + Math.cos(turn) * radius,
        y: centre.y + Math.sin(turn) * radius,
        turn,
      };
    },
    markOf(index) {
      const state = cases[index];
      if (!state) return null;
      if (marks.length === cases.length) return index;
      // A mark is an equal share of the cases with one state: the case takes its part of them.
      const order = cases.slice(0, index).filter((one) => one === state).length;
      const of = cases.filter((one) => one === state).length;
      const share = marks.filter((one) => one === state).length;
      return marks.indexOf(state) + Math.min(share - 1, Math.floor((order / of) * share));
    },
  };
}

/** A low eye in front of the range: the data stands high over the plain. */
export function mountainsForm(picture: HillsPicture, frame: PlateFrame): SeriesForm {
  const window = windowOf(frame, "behind");
  const { y, h } = window;
  const base = y + h * (frame.place === "side" ? 0.86 : 0.9);
  const top = Math.max(y + h * 0.2, frame.words.top + 14);
  // Data with no ups and downs is a high plain, with room for the sky over it.
  const values = picture.values.map((value) => value ?? (picture.gaps === "fall" ? 0 : null));
  const known = values.filter((value) => value !== null);
  const relief = known.length > 1 || picture.gaps === "stop" ? reliefOf(known, picture.max) : 1;
  return formOf(picture, frame, window, base, (base - top) * mix(0.5, 1, smooth(0, 0.6, relief)));
}

const reliefOf = (values: readonly number[], max: number) =>
  (Math.max(...values) - Math.min(...values)) / Math.max(1e-9, max);

/** A wave is about as tall as it is wide, so the sea rolls and has weight. */
export function seaForm(picture: HillsPicture, frame: PlateFrame): SeriesForm {
  const window = windowOf(frame, "behind");
  const { y, h } = window;
  const base = y + h * (frame.place === "side" ? 0.68 : 0.62);
  const top = Math.max(y + h * 0.24, frame.words.top + 14);
  const steepest = dataWidth(frame) * (frame.place === "side" ? 0.42 : 0.285);
  return formOf(picture, frame, window, base, Math.min(base - top, steepest));
}

function formOf(
  picture: HillsPicture,
  frame: PlateFrame,
  window: Window,
  base: number,
  rise: number,
): SeriesForm {
  const { max, limit } = picture;
  const width = dataWidth(frame);
  return {
    window,
    width,
    base,
    rise,
    series: seriesOf(
      { ...picture, keep: limit?.side === "below" ? "lowest" : "highest" },
      { left: window.x, width, base, rise },
    ),
    limitY: limit ? base - Math.min(1, Math.max(0, limit.value / max)) * rise : null,
  };
}

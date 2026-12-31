import type { CardPicture } from "../pictures/choose";
import { DISCS, fewer, type RingCase, TICKS } from "../pictures/ring";
import { besideWords, dataWidth, type PlateFrame, type Window, windowOf } from "./frame";
import { clamp, mix, smooth } from "./noise";
import { type Series, type Spot, seriesOf } from "./series";

/**
 * Where the data stands in each picture, in CSS px of the place. The plates draw on it, and the marks
 * of the page (a count, a limit, a pointer) stand on it too, so it does not load the press.
 */

export type RingPicture = Extract<CardPicture, { kind: "ring" }>;
export type HillsPicture = Extract<CardPicture, { kind: "hills" }>;
export type TunnelPicture = Extract<CardPicture, { kind: "tunnel" }>;
export type StemsPicture = Extract<CardPicture, { kind: "stems" }>;
export type PlainPicture = Extract<CardPicture, { kind: "plain" }>;
/** An ornament. `seed` gives each card its own one, and `border` is the woven band of the back. */
export type RosettePicture = { kind: "rosette"; seed?: number; border?: boolean };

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
  /** Is there a mark at this place, for one case and no other? */
  isMark: (index: number) => boolean;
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

export type TunnelsForm = {
  window: Window;
  /** The height of the ground, and half the height of a tunnel. */
  surface: number;
  high: number;
  rooms: { from: number; to: number; y: number; marked: boolean }[];
};

export type ReedsForm = {
  window: Window;
  /** The height of the water: zero. */
  base: number;
  /** The least room between two reeds. */
  room: number;
  /** In the order of their time. `index` is the place in the runs. */
  reeds: { x: number; tip: number; failed: boolean; index: number }[];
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
    isMark: (index) => marks.length === cases.length && index >= 0 && index < marks.length,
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

/** Calm water has the height of the sea, so the limit stands where it stands in a sea. */
export function calmForm({ limit }: PlainPicture, frame: PlateFrame) {
  const { window, base, rise } = seaPlace(frame);
  return { window, base, limitY: limit === null ? null : base - clamp(limit) * rise };
}

/** A step of no time still shows, in px. */
const LEAST = 3;
/** The most room between two steps, and the most height of a tunnel, in px. */
const DEEPER = 34;
const HIGH = 12.5;

/** The time goes from left to right, and each step is one level deeper. */
export function tunnelsForm({ steps }: TunnelPicture, frame: PlateFrame): TunnelsForm {
  const window = windowOf(frame, "under");
  const { x, y, w, h } = window;
  const surface = y + h * (frame.place === "card" ? 0.27 : 0.3);
  const [first, last] = [surface + h * 0.13, y + h * (frame.place === "card" ? 0.88 : 0.86)];
  const side = Math.max(14, w * 0.075);
  const wide = Math.min(dataWidth(frame), w - side) - side;
  const deeper = Math.min(DEEPER, (last - first) / Math.max(1, steps.length - 1));
  // Few steps stand in the middle of the ground.
  const top = first + (last - first - deeper * (steps.length - 1)) * 0.36;
  return {
    window,
    surface,
    high: clamp(deeper * 0.37, 1, HIGH),
    rooms: steps.map((step, index) => {
      const from = x + side + clamp(step.from) * wide;
      return {
        from,
        to: Math.max(from + LEAST, x + side + clamp(step.to) * wide),
        y: top + index * deeper,
        marked: step.marked,
      };
    }),
  };
}

/** The least room between two reeds, in px, when there is enough for all of them. */
const APART = 15;
/** A run that is very short beside the longest one still shows, as a shoot of this height in px. */
const SHOOT = 8;

/** Each reed stands at the time of its run, or as near to it as the reeds beside it let it. */
export function reedsForm({ runs }: StemsPicture, frame: PlateFrame): ReedsForm {
  const window = windowOf(frame, "behind");
  const { x, y, w, h } = window;
  const base = y + h * (frame.place === "side" ? 0.78 : 0.76);
  const top = Math.max(y + h * 0.2, frame.words.top + 12);
  const side = Math.max(16, w * 0.09);
  const wide = Math.min(dataWidth(frame), w - side) - side;
  const longest = Math.max(1, ...runs.map((run) => run.durationMs));
  const times = runs.map((run) => Date.parse(run.startedAt ?? ""));
  const [first, last] = [Math.min(...times), Math.max(...times)];
  // With no times, or one time for all, the order is all that is known.
  const isTimed = last > first;
  const order = runs.map((_, index) => index);
  if (isTimed) order.sort((a, b) => (times[a] as number) - (times[b] as number));
  const places = order.map((index, at) =>
    isTimed
      ? (((times[index] as number) - first) / (last - first)) * wide
      : ((at + 0.5) / runs.length) * wide,
  );
  const room = Math.min(APART, wide / Math.max(1, runs.length - 1));
  for (let i = 1; i < places.length; i++) {
    places[i] = Math.max(places[i] as number, (places[i - 1] as number) + room);
  }
  for (let i = places.length - 1; i >= 0; i--) {
    places[i] = Math.min(places[i] as number, (places[i + 1] ?? wide + room) - room);
  }
  return {
    window,
    base,
    room,
    reeds: order.map((index, at) => ({
      x: x + side + (places[at] as number),
      tip: base - Math.max(SHOOT, ((runs[index]?.durationMs ?? 0) / longest) * (base - top)),
      failed: runs[index]?.failed ?? false,
      index,
    })),
  };
}

/** The room of the woven band at an edge, in px. */
const BAND = 30;

/** The rosette fills the room between the words, inside the woven band. */
export function rosetteForm({ border }: RosettePicture, frame: PlateFrame) {
  const window = windowOf(frame, "whole");
  const { x, y, w, h } = window;
  const centre = { x: x + w / 2, y: y + h / 2 };
  return { window, centre, radius: Math.min(w * 0.42 - 8, h / 2 - (border ? BAND : 8)) / 1.06 };
}

const reliefOf = (values: readonly number[], max: number) =>
  (Math.max(...values) - Math.min(...values)) / Math.max(1e-9, max);

/** The sea has room for its waves over it, and for its depth under it. */
export function seaForm(picture: HillsPicture, frame: PlateFrame): SeriesForm {
  const { window, base, rise } = seaPlace(frame);
  return formOf(picture, frame, window, base, rise);
}

/** The metric of an alert is a sea, also when its limit is left out. */
export function isSea({ limit, sea }: HillsPicture): boolean {
  return limit !== null || sea === true;
}

/** A wave is about as tall as it is wide, so the sea rolls and has weight. */
function seaPlace(frame: PlateFrame) {
  const window = windowOf(frame, "behind");
  const { y, h } = window;
  const base = y + h * (frame.place === "side" ? 0.68 : 0.62);
  const top = Math.max(y + h * 0.24, frame.words.top + 14);
  const steepest = dataWidth(frame) * (frame.place === "side" ? 0.42 : 0.285);
  return { window, base, rise: Math.min(base - top, steepest) };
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
    limitY: limit
      ? base - Math.min(1, Math.max(0, limit.value / (max > 0 ? max : 1))) * rise
      : null,
  };
}

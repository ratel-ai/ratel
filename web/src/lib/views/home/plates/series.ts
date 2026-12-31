import type { HillsGaps } from "../pictures/choose";
import { clamp, mix, smooth } from "./noise";

/**
 * The line of a chart in a picture. It passes through each reading and never goes over one or under
 * one. Readings with no room between them share one point: the highest of them, or the lowest.
 *
 * A time with no reading is not a value: the line comes down to the ground beside it (`fall`), or it
 * stops at the last reading (`stop`) and a thin straight line goes on to the next one.
 */

export type Spot = { x: number; y: number };

export type SeriesBox = {
  left: number;
  width: number;
  /** The height of zero, and how far over it the value `max` stands. */
  base: number;
  rise: number;
};

export type Series = {
  /** Where each reading stands, or the one that its group shows; null where there is none. */
  readings: (Spot | null)[];
  /** The line: one for each stretch with no gap in it. */
  stretches: Spot[][];
  /** Over each gap where the line stops: from the last reading to the next one. */
  bridges: [Spot, Spot][];
  /** The readings with a gap at both sides, where the line stops at a gap. */
  alone: Spot[];
  /** The height of the ground at a place. Over a gap it goes level between the two readings. */
  yAt: (x: number) => number;
};

/** With less room between two readings, in px, one point stands for a group of them. */
const ROOM = 6;
/** How far beside its last reading the line is on the ground: at most this share of the width. */
const FLANK = 0.14;
/** It is there before the next time, so a missing one is a break in the line. */
const BEFORE = 0.86;
/** Times that are close together: a reading alone is a hill of at least this half width, in px. */
const FOOT = 13;
/** The length of a step along the curve between two readings, in px. */
const STEP = 1.6;

export function seriesOf(
  {
    values,
    max,
    gaps,
    keep = "highest",
  }: {
    values: readonly (number | null)[];
    max: number;
    gaps: HillsGaps;
    /** The reading that a group of them shows. */
    keep?: "highest" | "lowest";
  },
  { left, width, base, rise }: SeriesBox,
): Series {
  const last = values.length - 1;
  const readings = values.map((value, index) =>
    value === null
      ? null
      : {
          x: left + (last > 0 ? index / last : 0.5) * width,
          y: base - clamp(value / (max > 0 ? max : 1)) * rise,
        },
  );
  const size = Math.max(1, Math.ceil((ROOM * last) / width));
  const { points, parts } = grouped(readings, size, keep, gaps);
  // The line goes to its two edges, also when the point of the first group is not the first reading.
  if (size > 1) {
    const [first, end] = [parts[0]?.[0], parts.at(-1)?.at(-1)];
    if (first && readings[0]) parts[0]?.unshift({ x: left, y: first.y });
    if (end && readings.at(-1)) parts.at(-1)?.push({ x: left + width, y: end.y });
  }
  const stretches = parts.map((part, index) => {
    const line = curved(part);
    if (gaps === "stop") return line;
    const flank = (from: Spot, way: 1 | -1) => {
      const other = way > 0 ? parts[index + 1]?.[0] : parts[index - 1]?.at(-1);
      // The line of a chart goes to its two ends. A reading that is all of it stands alone.
      if (!other && last > 0) return [];
      // Two stretches share the room between them, and the next time has no value already.
      const reach = Math.min(
        FLANK * width,
        last > 0 ? Math.max(FOOT, ((size * width) / last) * BEFORE) : width,
        other ? Math.abs(other.x - from.x) / 2 : width,
      );
      const steps = Math.max(5, Math.ceil(reach / STEP));
      return Array.from({ length: steps }, (_, step) => {
        const t = (step + 1) / steps;
        return { x: from.x + way * t * reach, y: mix(from.y, base, smooth(0, 1, t)) };
      });
    };
    return [...flank(part[0] as Spot, -1).reverse(), ...line, ...flank(part.at(-1) as Spot, 1)];
  });
  const isStop = gaps === "stop";
  return {
    readings: points,
    stretches: stretches.filter((stretch) => stretch.length > 1),
    bridges: isStop
      ? parts.slice(1).map((part, index) => [parts[index]?.at(-1) as Spot, part[0] as Spot])
      : [],
    alone: isStop ? parts.filter((part) => part.length === 1).flat() : [],
    yAt: heightOf(stretches.flat(), base),
  };
}

/** One reading for each group of `size`, and the parts of the line: a new one after each gap. */
function grouped(
  readings: readonly (Spot | null)[],
  size: number,
  keep: "highest" | "lowest",
  gaps: HillsGaps,
): { points: (Spot | null)[]; parts: Spot[][] } {
  const points: (Spot | null)[] = [];
  const parts: Spot[][] = [];
  let last = -1;
  for (let from = 0; from < readings.length; from += size) {
    let best = -1;
    for (let index = from; index < Math.min(readings.length, from + size); index++) {
      const [reading, found] = [readings[index], readings[best]];
      if (!reading) continue;
      if (!found || (keep === "highest" ? reading.y < found.y : reading.y > found.y)) best = index;
    }
    const point = readings[best] ?? null;
    points.push(point);
    if (!point) continue;
    // Where the line falls to the ground, a gap inside a group is one more low reading.
    const isGap =
      gaps === "stop"
        ? readings.slice(last + 1, best).includes(null)
        : points.length > 1 && !points.at(-2);
    if (last >= 0 && !isGap) parts.at(-1)?.push(point);
    else parts.push([point]);
    last = best;
  }
  return { points, parts };
}

/** The way of a line at one of its points: how much `y` grows for each px to the right. */
export function slopeAt(line: readonly Spot[], index: number): number {
  const a = line[Math.max(0, index - 1)] as Spot;
  const b = line[Math.min(line.length - 1, index + 1)] as Spot;
  return b.x === a.x ? 0 : (b.y - a.y) / (b.x - a.x);
}

function heightOf(spots: readonly Spot[], base: number): Series["yAt"] {
  const last = spots.length - 1;
  return (x) => {
    if (last < 0) return base;
    if (x <= (spots[0] as Spot).x) return (spots[0] as Spot).y;
    if (x >= (spots[last] as Spot).x) return (spots[last] as Spot).y;
    let [low, high] = [0, last];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if ((spots[middle] as Spot).x <= x) low = middle;
      else high = middle;
    }
    const [a, b] = [spots[low] as Spot, spots[high] as Spot];
    return b.x === a.x ? b.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
  };
}

/** The readings with a smooth curve between them, which is level at each top and each bottom. */
function curved(readings: readonly Spot[]): Spot[] {
  const rises = readings.slice(1).map((spot, i) => spot.y - (readings[i] as Spot).y);
  const leans = readings.map((_, i) => {
    const [a, b] = [rises[i - 1], rises[i]];
    if (a === undefined || b === undefined || a * b <= 0) return 0;
    return (2 * a * b) / (a + b);
  });
  return readings.flatMap((spot, i) => {
    const next = readings[i + 1];
    if (!next) return [spot];
    const steps = Math.max(1, Math.ceil((next.x - spot.x) / STEP));
    const [from, to] = [Math.min(spot.y, next.y), Math.max(spot.y, next.y)];
    return Array.from({ length: steps }, (_, step) => {
      const t = step / steps;
      const [t2, t3] = [t * t, t * t * t];
      const y =
        (2 * t3 - 3 * t2 + 1) * spot.y +
        (t3 - 2 * t2 + t) * (leans[i] as number) +
        (3 * t2 - 2 * t3) * next.y +
        (t3 - t2) * (leans[i + 1] as number);
      return { x: spot.x + (next.x - spot.x) * t, y: clamp(y, from, to) };
    });
  });
}

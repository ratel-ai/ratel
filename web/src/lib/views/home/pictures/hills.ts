import { clamp, outline, polygon, type StrokePoint, smooth, swell } from "./stroke";

/**
 * A chart over time as a range of hills. The front line is the data: it passes through each reading,
 * from zero, and never over one. Beside a time with no reading it comes down at once to the plain, so
 * a reading alone is a peak. Where that would read as a fall to zero (`gaps: "stop"`: a rate, or a
 * limit that a value must not fall under), it stops at the last reading, and a reading alone is a dot:
 * a thin straight line (`bridges`) goes on to the next reading, so the range stays one shape and a
 * person sees where there is data. The lines under it follow its form and become the plain: the left
 * sides are in the light, the right sides are dark. A limit is a straight line, and what is on the wrong
 * side of it is solid.
 */

/** Where the hills stand: `base` is zero, `top` is `max`, and the plain ends at `floor`. */
export type HillsBox = { w: number; top: number; base: number; floor: number };

export type HillsLimit = { value: number; side: "above" | "below" };

/** What a time with no reading is: nothing happened, or nothing is known. */
export type HillsGaps = "fall" | "stop";

export type Hills = {
  /** Where each reading stands; null where there is none. */
  readings: ({ x: number; y: number } | null)[];
  /** The data. */
  line: string;
  /** The parts of the data on the wrong side of the limit. */
  over: string;
  /** Over each gap where the line stops: thin and straight, from the last reading to the next one. */
  bridges: string;
  /** The readings alone, when the line stops at a gap. */
  dots: { x: number; y: number; over: boolean }[];
  limitY: number | null;
  shade: string;
  shine: string;
};

/** The lines go a little past each edge, so no end shows. */
const BLEED = 4;
/** The columns of the lines under the front one. */
const COLUMNS = 120;
/** Over this many readings, the front line goes from one to the next. */
const DENSE = 90;
/** How far beside its last reading the front line is on the plain. */
const FLANK = 15;
/** The width of the line over a gap: it says that nothing is known there. */
const BRIDGE = 0.8;

export function hills({
  values,
  max,
  box,
  limit = null,
  gaps = "fall",
  lines = 14,
}: {
  values: readonly (number | null)[];
  /** The value at the top of the box. */
  max: number;
  box: HillsBox;
  limit?: HillsLimit | null;
  gaps?: HillsGaps;
  lines?: number;
}): Hills {
  const { w, top, base } = box;
  const scale = max > 0 ? max : 1;
  const yOf = (value: number) => base - clamp(value / scale) * (base - top);
  const xOf = (index: number) => (values.length > 1 ? (index / (values.length - 1)) * w : w / 2);
  const readings = values.map((value, index) =>
    value === null ? null : { x: xOf(index), y: yOf(value) },
  );
  const limitY = limit ? yOf(limit.value) : null;
  const crests = crestsOf(readings, box, gaps);
  const alone = gaps === "stop" ? crests.filter((crest) => crest.length === 1).flat() : [];
  return {
    readings,
    line: crests
      .filter((crest) => crest.length > 1)
      .map((crest) => outline(weighed(crest)))
      .join(""),
    bridges:
      gaps === "stop"
        ? crests
            .slice(1)
            .map((crest, index) => bridge(crests[index]?.at(-1), crest[0]))
            .join("")
        : "",
    dots: alone.map(({ x, y }) => ({
      x,
      y,
      over: limit !== null && limitY !== null && wrongSide(limit.side, limitY, y),
    })),
    over: limit && limitY !== null ? crests.map((c) => beyond(c, limitY, limit.side)).join("") : "",
    limitY,
    ...slopes((x) => (base - heightAt(crests, x, base, gaps)) / (base - top), box, lines),
  };
}

/** The lines of a plain with nothing on it: a picture whose data is not there. */
export function plain(box: HillsBox, lines = 14): string {
  return slopes(() => 0, box, lines).shade;
}

type Spot = { x: number; y: number };

/** Where the limit's rule is broken; a smaller `y` is a higher value. */
const wrongSide = (side: HillsLimit["side"], limitY: number, y: number) =>
  side === "above" ? y < limitY : y > limitY;

const bridge = (from: Spot | undefined, to: Spot | undefined): string =>
  from && to ? outline([from, to].map((spot) => ({ ...spot, w: BRIDGE }))) : "";

/** The front line: one for each stretch of readings with no gap, from the plain and back to it. */
function crestsOf(readings: Hills["readings"], { w, base }: HillsBox, gaps: HillsGaps): Spot[][] {
  const stretches: Spot[][] = [];
  readings.forEach((reading, index) => {
    if (!reading) return;
    if (index > 0 && readings[index - 1]) stretches.at(-1)?.push(reading);
    else stretches.push([reading]);
  });
  return stretches.map((stretch, index) => {
    if (gaps === "stop" && stretch.length === 1) return stretch;
    const [first, last] = [stretch[0], stretch.at(-1)] as [Spot, Spot];
    const side = (from: Spot, way: 1 | -1) => {
      if (gaps === "stop") return [];
      // Two stretches share the room between them.
      const other = way > 0 ? stretches[index + 1]?.[0] : stretches[index - 1]?.at(-1);
      const flank = other ? Math.min(FLANK, Math.abs(other.x - from.x) / 2) : FLANK;
      return [0.12, 0.26, 0.42, 0.6, 0.8, 1].map((t) => ({
        x: from.x + way * t * flank,
        y: base - (base - from.y) * (1 - t) ** 1.7,
      }));
    };
    return [
      ...(first.x <= 0 ? [{ x: -BLEED, y: first.y }] : side(first, -1).reverse()),
      ...(readings.length > DENSE ? stretch : curved(stretch)),
      ...(last.x >= w ? [{ x: w + BLEED, y: last.y }] : side(last, 1)),
    ];
  });
}

/** The readings of one stretch, with the curve between them. */
function curved(stretch: readonly Spot[]): Spot[] {
  const y = curve(stretch.map((spot) => spot.y));
  return stretch.flatMap((spot, index) => {
    const next = stretch[index + 1];
    if (!next) return [spot];
    const steps = Math.max(2, Math.ceil((next.x - spot.x) / 3));
    return Array.from({ length: steps }, (_, step) => {
      if (step === 0) return spot;
      const t = step / steps;
      return { x: spot.x + (next.x - spot.x) * t, y: y(index + t) };
    });
  });
}

/**
 * The height of the front line at `x`. Where there is none: the plain, or with `stop` the level
 * between the two readings beside it, so the ground does not fall where nothing is known.
 */
function heightAt(crests: readonly Spot[][], x: number, base: number, gaps: HillsGaps): number {
  if (gaps === "stop") {
    const spots = crests.flat();
    const next = spots.findIndex((spot) => spot.x >= x);
    if (next <= 0) return (next === 0 ? spots[0] : spots.at(-1))?.y ?? base;
    const [a, b] = [spots[next - 1], spots[next]] as [Spot, Spot];
    return b.x === a.x ? b.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
  }
  for (const crest of crests) {
    const next = crest.findIndex((spot) => spot.x >= x);
    if (next < 0 || (next === 0 && (crest[0]?.x ?? 0) > x)) continue;
    const [a, b] = [crest[Math.max(0, next - 1)], crest[next]] as [Spot, Spot];
    return b.x === a.x ? b.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
  }
  return base;
}

/** A crest is a little wider on its dark side, and thin on a needle, whose inside must show. */
function weighed(crest: readonly { x: number; y: number }[]): StrokePoint[] {
  return crest.map((point, index) => {
    const a = crest[Math.max(0, index - 1)] ?? point;
    const b = crest[Math.min(crest.length - 1, index + 1)] ?? point;
    const slope = b.x === a.x ? 0 : (b.y - a.y) / (b.x - a.x);
    return { ...point, w: 1.9 + 0.9 * smooth(0.2, 2, slope) - 1.1 * smooth(2, 7, Math.abs(slope)) };
  });
}

/** The parts between a crest and the limit, on the side that the limit names. */
function beyond(
  crest: readonly { x: number; y: number }[],
  limitY: number,
  side: HillsLimit["side"],
): string {
  if (crest.length < 2) return "";
  const wrong = (y: number) => wrongSide(side, limitY, y);
  const parts: number[][][] = [];
  crest.forEach((point, index) => {
    const before = crest[index - 1];
    if (before && wrong(before.y) !== wrong(point.y)) {
      const share = (limitY - before.y) / (point.y - before.y);
      const cross = [before.x + (point.x - before.x) * share, limitY];
      if (wrong(point.y)) parts.push([cross]);
      else parts.at(-1)?.push(cross);
    }
    if (!wrong(point.y)) return;
    if (!before) parts.push([[point.x, limitY]]);
    parts.at(-1)?.push([point.x, point.y]);
    if (index === crest.length - 1) parts.at(-1)?.push([point.x, limitY]);
  });
  return parts.map(polygon).join("");
}

/** The lines under the crest, each one flatter and lower than the one before it. */
function slopes(at: (x: number) => number, { w, top, base, floor }: HillsBox, lines: number) {
  const xs = Array.from(
    { length: COLUMNS },
    (_, i) => -BLEED + (i / (COLUMNS - 1)) * (w + 2 * BLEED),
  );
  const step = (xs[1] ?? 0) - (xs[0] ?? 0);
  let row = xs.map((x) => at(clamp(x, 0, w)));
  // Low hills have their light and their dark sides too.
  const steepest = Math.max(
    ...row.map((value, i) => Math.abs(value - (row[i - 1] ?? value)) * ((base - top) / step)),
  );
  const relief = steepest > 0.05 ? clamp(1.5 / steepest, 1, 3) : 1;
  let [shade, shine] = ["", ""];
  for (let k = 1; k <= lines; k++) {
    const t = k / lines;
    row = spread(row, 2 + k);
    const ys = row.map(
      (value) => base + (floor - base) * t ** 1.1 - value * (base - top) * (1 - t) ** 1.25,
    );
    const slope = (i: number) =>
      (relief * ((ys[Math.min(COLUMNS - 1, i + 1)] ?? 0) - (ys[Math.max(0, i - 1)] ?? 0))) /
      (2 * step);
    const ends = 1 - smooth(0.42, 1.04, t);
    const line = (width: (slope: number, x: number) => number) =>
      swell(
        xs.map((x, i) => ({
          x,
          y: ys[i] ?? 0,
          w: width(slope(i), x) * ends,
        })),
      );
    // On the plain a line breaks into long strokes that are never equal.
    const broken = (x: number) =>
      smooth(
        -0.75 + 0.9 * t,
        0.55 + 0.5 * t,
        Math.sin(x / 61 + k * 2.3) + 0.55 * Math.sin(x / 23 - k * 1.3),
      );
    shade += line((s, x) => {
      const steep = smooth(0.04, 0.5, Math.abs(s));
      const width = 0.75 + 2.5 * smooth(0.02, 1.5, s) - 0.4 * smooth(0, 1, -s);
      return width * (steep + (1 - steep) * broken(x));
    });
    shine += line((s) => 2.2 * smooth(0.14, 1.4, -s));
  }
  return { shade, shine };
}

function spread(row: number[], times: number): number[] {
  let now = row;
  for (let turn = 0; turn < times; turn++) {
    now = now.map((value, i) => {
      const a = now[Math.max(0, i - 1)] ?? value;
      const b = now[Math.min(now.length - 1, i + 1)] ?? value;
      return value + 0.3 * (a + b - 2 * value);
    });
  }
  return now;
}

/** A smooth curve through values at 0, 1, 2…, which never goes over a reading or under one. */
function curve(values: readonly number[]): (at: number) => number {
  const last = values.length - 1;
  if (last < 1) return () => values[0] ?? 0;
  const rise = values.slice(1).map((value, i) => value - (values[i] ?? 0));
  const lean = values.map((_, i) => {
    const [a, b] = [rise[i - 1], rise[i]];
    if (a === undefined || b === undefined || a * b <= 0) return 0;
    return (2 * a * b) / (a + b);
  });
  return (at) => {
    const i = clamp(Math.floor(at), 0, last - 1);
    const t = clamp(at - i);
    const [t2, t3] = [t * t, t * t * t];
    const [a = 0, b = 0, m = 0, n = 0] = [values[i], values[i + 1], lean[i], lean[i + 1]];
    const value =
      (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * m + (3 * t2 - 2 * t3) * b + (t3 - t2) * n;
    return clamp(value, Math.min(a, b), Math.max(a, b));
  };
}

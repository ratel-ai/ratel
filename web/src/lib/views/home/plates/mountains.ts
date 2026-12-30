import { type HillsPicture, mountainsForm, type SeriesForm } from "./forms";
import { fadeOf, type PlateFrame, quietOf } from "./frame";
import { engraveGlobe } from "./globe";
import { Lines, rankOf } from "./lines";
import { chance, clamp, createNoise, mix, smooth } from "./noise";
import { dot, type Plate, STILL } from "./plate";
import { type Spot, slopeAt } from "./series";

/**
 * A chart over time as a mountain range. The crest in front is the data, in the accent ink. The ranges
 * behind it are an echo of the same data, lower and further away: they say nothing. In front of the
 * crest the lines wrap around each peak and become the plain.
 *
 * Light comes from the low sun at the left: light lines on the left slopes, dark lines on the right.
 */

/** The width of a column of the ground, in px. */
const STEP = 2.6;
const RANGES = 28;
/** The most lines between two ranges, and the lines of the slope in front: powers of 2. */
const BETWEEN = 16;
const SLOPE = 64;
/** The numbers of one range, over the width of the data. */
const PARTS = 256;
const noise = createNoise(19);

/** One line of the ground: its height on the page and over its own plain, for each column. */
type Row = { ys: Float32Array; high: Float32Array; near: number; whole: boolean; rank: number };

type Ground = SeriesForm & {
  /** Where the plain meets the sky, and the point that far ranges shrink to. */
  horizon: number;
  eye: number;
  columns: number;
  xAt: (column: number) => number;
  crest: Float32Array;
  peaks: number[];
  /** Low hills have their light and their dark sides too: how much steeper the light sees them. */
  gain: number;
  /** From 0 to 1 for each column: how much the data goes up and down near it. */
  relief: Float32Array;
};

export function mountainsPlate(picture: HillsPicture, frame: PlateFrame): Plate {
  const ground = groundOf(mountainsForm(picture, frame));
  const back = new Lines();
  const behind = farRanges(ground);
  const rows = [...behind, ...frontSlope(ground)];
  drawSun(back, ground, rows);
  drawGround(back, ground, rows, behind.length);
  const front = new Lines();
  drawCrest(front, ground);
  const { window, series } = ground;
  const top = series.readings.reduce<Spot | null>(
    (best, spot) => (spot && (!best || spot.y < best.y) ? spot : best),
    null,
  );
  return {
    setting: {
      window,
      fade: fadeOf(frame, window, { bottom: 34, arc: 0, rag: 30 }),
      quiet: quietOf(frame),
      finest: 2.9,
      madeFor: "middle",
      clouds: 0.2,
    },
    focus: top ?? { x: window.x + window.w / 2, y: ground.base },
    layers: () => [back, front],
    ...STILL,
  };
}

function groundOf(form: SeriesForm): Ground {
  const { window, series, base, rise } = form;
  const columns = Math.ceil(window.w / STEP) + 3;
  const xAt = (i: number) => window.x + (i - 1) * STEP;
  const crest = Float32Array.from({ length: columns }, (_, i) => series.yAt(xAt(i)));
  return {
    ...form,
    horizon: window.y + window.h * 0.43,
    eye: window.x + window.w * 0.14,
    columns,
    xAt,
    crest,
    peaks: withSpurs(peaksOf(crest, base, rise).map(xAt), window),
    gain: gainOf(crest),
    relief: reliefOf(crest, rise),
  };
}

/* The ground ------------------------------------------------------------------------------------ */

function drawGround(lines: Lines, ground: Ground, rows: readonly Row[], fronts: number): void {
  const { columns, xAt, crest, peaks, relief, gain, rise } = ground;
  const cut = cutsOf(rows, columns);
  // How low the hills are. Their light and their dark sides wander to the right as the ground comes
  // nearer, and end before the plain, so no dark band stands upright from the crest to the plain.
  const low = clamp(gain - 1);
  rows.forEach((row, index) => {
    const { ys, high, near } = row;
    const inFront = index >= fronts;
    const depth = inFront ? (index - fronts) / SLOPE : 0.16 + (1 - near) * 0.5;
    const next = rows[index + 1]?.ys;
    const before = index === fronts ? crest : rows[index - 1]?.ys;
    lines.begin("tone", "tone", { rank: row.rank, seed: chance(index, 71) });
    // A needle throws a short shadow: the shadow comes from the wide form of the rock.
    const wide = blurred(high, 9);
    const drift = low * depth * (34 + 16 * noise(depth * 4, 2.6));
    const fall = 1 - low * smooth(0.15, 0.62, depth) * 0.9;
    let shadow = -1e6;
    for (let i = 0; i < columns; i++) {
      const x = xAt(i);
      const y = ys[i] as number;
      const up = high[i] as number;
      // Low light from the left: a peak throws its shadow over the valley at its right.
      shadow = Math.max(shadow - STEP * 0.95, wide[i] as number);
      const ends = inFront
        ? (1 - smooth(0.7, 1, depth)) * smooth(0.5, 6, y - (crest[i] as number))
        : mix(0.5, 1, smooth(0.15, 0.4, near));
      const seen = smooth(1, 12, cut[index * columns + i] as number) * ends;
      if (seen <= 0) {
        lines.add(x, y, 0, 0, 0);
        continue;
      }
      const slope = slopeIn(high, i);
      const [below, above] = [next?.[i] ?? y + 3.4, before?.[i] ?? y - 3.4];
      const gap = clamp((below - above) / 2, 0.02, 6) / Math.sqrt(1 + slope * slope);
      // On the plain the shadow is a light one.
      const shade = smooth(0, 60, shadow - up) * mix(0.3, 1, smooth(0, 0.22, up / (rise * near)));
      const rock = rockAt(x, depth, peaks);
      // Rock stands where there is a mountain. A high plain has only its long strokes.
      const rocky =
        smooth(0.22, 0.47, up / (rise * near)) *
        smooth(0, 0.07, depth) *
        rock.keep *
        (relief[i] as number);
      const side = clamp(
        clamp(slopeIn(high, i - drift) * gain * 0.62, -1, 1) * 0.8 * fall +
          rock.side * 0.62 * rocky -
          shade * 0.8,
        -1,
        1,
      );
      // On the plain a line breaks into long strokes with gaps that are never equal.
      const stroke = noise(x / 88, index * 0.77) + noise(x / 31, index * 1.31) * 0.35;
      const broken = mix(smooth(-0.34, 0.2, stroke), 1, smooth(0.05, 0.34, Math.abs(side)));
      const light =
        0.635 +
        side * (side > 0 ? 0.36 : 0.56) +
        (stroke - 0.2) * mix(0.17, 0.07, relief[i] as number);
      const bend = inFront ? (0.5 - rock.lift) * 5 * rocky : 0;
      lines.add(x, y + bend, gap * (row.whole ? 1.1 : 1), light, seen * broken);
    }
    lines.end();
  });
}

/** How steep a row is at a column, or between two columns. */
function slopeIn(high: Float32Array, column: number): number {
  const i = clamp(Math.round(column), 0, high.length - 1);
  const [a, b] = [high[Math.max(0, i - 1)], high[Math.min(high.length - 1, i + 1)]];
  return ((b as number) - (a as number)) / (2 * STEP);
}

/** The ranges behind the data, from the back. Each one is lower, and its peaks are not the same. */
function farRanges(ground: Ground): Row[] {
  const { window, width, base, rise, horizon, eye, columns, xAt } = ground;
  const ranges = Array.from({ length: RANGES }, (_, age) => rangeOf(ground, age)).reverse();
  const nearness = (index: number) => 1 / (1 + (RANGES - 1 - index) * 0.17);
  const rows: Row[] = [];
  for (let index = 0; index < RANGES - 1; index++) {
    const [here, there] = [ranges[index] as Float32Array, ranges[index + 1] as Float32Array];
    const [from, to] = [nearness(index), nearness(index + 1)];
    const climb = Math.max(0, Math.max(...there) - Math.max(...here)) * to;
    const apart = (to - from) * (base - horizon) + climb;
    const parts = clamp(2 ** Math.round(Math.log2(Math.max(1, apart / 3))), 1, BETWEEN);
    for (let part = 0; part < parts; part++) {
      const share = part / parts;
      const near = mix(from, to, share);
      const plain = mix(horizon, base, near);
      const ys = new Float32Array(columns);
      const high = new Float32Array(columns);
      for (let i = 0; i < columns; i++) {
        const at = clamp(((xAt(i) - eye) / near + eye - window.x) / width) * PARTS;
        const k = Math.min(PARTS - 1, Math.floor(at));
        const heightIn = (range: Float32Array) =>
          mix(range[k] as number, range[k + 1] as number, at - k);
        const up = mix(heightIn(here), part === 0 ? 0 : heightIn(there), share) * near;
        high[i] = up;
        ys[i] = plain - up;
      }
      rows.push({
        ys,
        high,
        near,
        whole: part === 0,
        rank: part > 0 ? rankOf(part) : parts > 1 ? 9 : rankOf(index),
      });
    }
  }
  return rise > 0 ? rows : [];
}

/** The heights of the range that is `age` steps behind the data: the same peaks, moved and lower. */
function rangeOf({ window, width, base, series }: Ground, age: number): Float32Array {
  const heights = Float32Array.from(
    { length: PARTS + 1 },
    (_, i) => base - series.yAt(window.x + (i / PARTS) * width),
  );
  if (age === 0) return heights;
  // The rock wears down: behind a needle there are wide hills, not more needles.
  const worn = blurred(heights, 2 + age * 1.6);
  const low = Math.min(...heights);
  // Behind a needle the hills are low, so the needle stays the one mountain.
  const whole = Math.max(...blurred(heights, 8)) / Math.max(1, Math.max(...heights));
  const wide = mix(0.1, 1, smooth(0.35, 0.68, whole));
  const share = wide * (0.2 + 0.8 * clamp(1 - age * 0.12));
  return worn.map((_, i) => {
    const u = i / PARTS;
    const moved = i + noise(u * 2.1 + 3, age * 1.9) * PARTS * 0.06;
    const at = Math.round(clamp(moved, 0, PARTS));
    const own = 0.95 + 0.62 * noise(u * 3.3 + 1, age * 2.7 + 5);
    return low + ((worn[at] as number) - low) * share * clamp(own, 0.5, 1.1);
  });
}

/** The slope in front of the data: the crest sinks and spreads until it is the plain. */
function frontSlope({ base, crest, columns, window }: Ground): Row[] {
  const rows: Row[] = [];
  // The slope takes the room under the plain, up to the end of the picture.
  const foot = Math.min(16, (window.y + window.h - base) * 0.45);
  let high: Float32Array = crest.map((y) => base - y);
  let last = high;
  for (let k = 1; k <= SLOPE; k++) {
    for (let turn = 0; turn < 4; turn++) high = spread(high);
    const e = k / SLOPE;
    const fall = (1 - e) ** 1.12;
    const now = new Float32Array(columns);
    const ys = new Float32Array(columns);
    for (let i = 0; i < columns; i++) {
      const up = Math.min((high[i] as number) * fall, (last[i] as number) - 0.02);
      now[i] = up;
      ys[i] = base + e * foot - up;
    }
    rows.push({ ys, high: now, near: 1, whole: false, rank: rankOf(k) });
    last = now;
  }
  return rows;
}

function spread(high: Float32Array): Float32Array {
  const last = high.length - 1;
  return high.map((value, i) => {
    const a = high[Math.max(0, i - 1)] as number;
    const b = high[Math.min(last, i + 1)] as number;
    return value + 0.3 * (a + b - 2 * value);
  });
}

/** The mean of what is near each place, three times: a soft form with no corner. */
function blurred(high: Float32Array, size: number): Float32Array {
  const reach = Math.max(1, Math.round(size));
  const last = high.length - 1;
  let now = high;
  for (let turn = 0; turn < 3; turn++) {
    const from: Float32Array = now;
    let sum = 0;
    for (let j = -reach; j <= reach; j++) sum += from[clamp(j, 0, last)] as number;
    now = from.map((_, i) => {
      const mean = sum / (2 * reach + 1);
      sum +=
        (from[Math.min(last, i + reach + 1)] as number) - (from[Math.max(0, i - reach)] as number);
      return mean;
    });
  }
  return now;
}

/** How far each visible point is over the nearer line that hides the ground behind it. */
function cutsOf(rows: readonly Row[], columns: number): Float32Array {
  const cut = new Float32Array(rows.length * columns);
  for (let i = 0; i < columns; i++) {
    let [highest, edge, hidden] = [1e6, 1e6, false];
    for (let index = rows.length - 1; index >= 0; index--) {
      const y = rows[index]?.ys[i] as number;
      if (y < highest) {
        if (hidden) edge = highest;
        cut[index * columns + i] = edge - y;
        highest = y;
        hidden = false;
      } else hidden = true;
    }
  }
  return cut;
}

/**
 * The rock: ridges run down from each peak and wander. Each one has a side in the light (1) and a side
 * in the dark (-1). `depth` goes from 0 at the crest to 1 on the plain. The light side tapers before
 * the edge, so the bare paper makes the edge.
 */
function rockAt(x: number, depth: number, peaks: readonly number[]) {
  let peak = peaks[0] ?? -1e6;
  let second = 1e6;
  for (const one of peaks) {
    if (Math.abs(one - x) < Math.abs(peak - x)) peak = one;
  }
  for (const one of peaks) if (one !== peak) second = Math.min(second, Math.abs(one - x));
  const turn = Math.atan2(depth * 210 + 1.5, x - peak) / Math.PI;
  const at =
    // Right under a peak the light side ends and the dark one starts.
    (turn - 0.5) * 5.6 + noise(x / 34 + 7, depth * 5) * 0.55 + noise(x / 13, depth * 15) * 0.16;
  const saw = at - Math.floor(at);
  return {
    side: saw < 0.5 ? smooth(0, 0.1, saw) - smooth(0.32, 0.5, saw) : -smooth(0.5, 0.66, saw),
    lift: Math.abs(saw - 0.5) * 2,
    // Rock stands near its peak, and the rock of two peaks does not meet.
    keep: smooth(150, 80, Math.abs(peak - x)) * smooth(2, 40, second - Math.abs(peak - x)),
  };
}

function reliefOf(crest: Float32Array, rise: number): Float32Array {
  const reach = Math.round(crest.length * 0.16);
  return crest.map((_, i) => {
    const near = crest.subarray(Math.max(0, i - reach), i + reach + 1);
    return smooth(0.14, 0.4, (Math.max(...near) - Math.min(...near)) / Math.max(1, rise));
  });
}

function gainOf(crest: Float32Array): number {
  let steepest = 0;
  for (let i = 4; i < crest.length; i++) {
    const rise = Math.abs((crest[i] as number) - (crest[i - 4] as number));
    steepest = Math.max(steepest, rise / (4 * STEP));
  }
  // What is almost level stays a plain.
  return steepest > 0.08 ? clamp(1.7 / steepest, 1, 2.6) : 1;
}

/** Rock also runs down a long slope with no peak: from places on the crest that are not too near. */
function withSpurs(peaks: readonly number[], { x, w }: { x: number; w: number }): number[] {
  const all = [...peaks];
  for (let at = x + w * 0.04; at < x + w; at += w * 0.045) {
    if (all.every((one) => Math.abs(one - at) > w * 0.2)) all.push(at);
  }
  return all;
}

/** The columns where the data has a clear top. */
function peaksOf(crest: Float32Array, base: number, rise: number): number[] {
  const reach = Math.max(3, Math.round(crest.length * 0.05));
  const found: number[] = [];
  for (let i = 1; i < crest.length - 1; i++) {
    const y = crest[i] as number;
    if (base - y < rise * 0.3) continue;
    let isTop = true;
    for (let j = Math.max(0, i - reach); j <= Math.min(crest.length - 1, i + reach) && isTop; j++) {
      // Of a level top, the first column is the peak.
      if ((crest[j] as number) < y || (j < i && crest[j] === y)) isTop = false;
    }
    if (isTop) found.push(i);
  }
  return found;
}

/* The sun and the data --------------------------------------------------------------------------- */

/** A low sun behind the range. It ends in points where the rock stands before it. */
function drawSun(lines: Lines, { window, horizon, columns }: Ground, rows: readonly Row[]): void {
  const { x, w, h } = window;
  const r = Math.min(w, h * 1.22) * 0.092;
  const skyline = new Float32Array(columns).fill(1e6);
  for (const { ys } of rows) {
    ys.forEach((y, i) => {
      if (y < (skyline[i] as number)) skyline[i] = y;
    });
  }
  engraveGlobe(lines, {
    x: x + w * 0.17,
    y: horizon - h * 0.045,
    r,
    gap: 3.3,
    lightAt: (_, y) => 0.97 - 0.1 * smooth(0.1, -0.95, y),
    tilt: 0.34,
    roll: -0.3,
    keepAt: (px, py) =>
      smooth(1, 9, (skyline[clamp(Math.round((px - x) / STEP) + 1, 0, columns - 1)] ?? 0) - py),
  });
}

/** The data in the accent ink. It swells where the rock falls into the dark. */
function drawCrest(lines: Lines, { series, window, width }: Ground): void {
  for (const [from, to] of series.bridges) {
    lines.begin("rule", "ink");
    lines.add(from.x, from.y, 0.9, 1);
    lines.add(to.x, to.y, 0.9, 1);
    lines.end();
  }
  for (const stretch of series.stretches) {
    // The data is whole, also where the picture around it ends.
    lines.begin("rule", "accent", { hold: 1 });
    const wide = (index: number) => {
      const slope = slopeAt(stretch, index);
      // A needle is thin, so its two sides stay apart.
      return 1.5 + 1.1 * smooth(0.1, 2.4, slope) - 0.9 * smooth(5, 14, Math.abs(slope));
    };
    const [first, last] = [stretch[0] as Spot, stretch.at(-1) as Spot];
    // The line goes past the edge of a card, so no end shows.
    if (first.x <= window.x) lines.add(first.x - 4, first.y, wide(0), 1);
    stretch.forEach((spot, index) => {
      lines.add(spot.x, spot.y, wide(index), 1);
    });
    if (last.x >= window.x + window.w - 0.5 && width >= window.w) {
      lines.add(last.x + 4, last.y, wide(stretch.length - 1), 1);
    }
    lines.end();
  }
  for (const spot of series.alone) dot(lines, "accent", spot, 2.6);
}

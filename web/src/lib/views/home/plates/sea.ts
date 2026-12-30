import type { HillsLimit } from "../pictures/hills";
import { type HillsPicture, type SeriesForm, seaForm } from "./forms";
import { fadeOf, type PlateFrame, quietOf } from "./frame";
import { Lines, rankOf } from "./lines";
import { chance, clamp, createNoise, mix, smooth } from "./noise";
import { dot, type Plate, STILL } from "./plate";
import { type Spot, slopeAt } from "./series";

/**
 * The metric of an alert as a rolling sea. The crest is the exact series. The lines of the water keep
 * an equal distance from it, and with depth they become calm and level. The steep side of a wave is
 * dark.
 *
 * The limit is a straight line. Foam stands only where the value is on its wrong side: in the wave over
 * a limit from above, and between the water and the line over it for a limit from below.
 */

/** The width of a column of the water, in px. The form needs fine ones, and the drawing each second. */
const STEP = 0.8;
const DRAWN = 2;
/** The room between two lines of the water. Foam has a line between two of them. */
const GAP = 3.2;
const HALF = GAP / 2;
const noise = createNoise(29);

type Sea = SeriesForm & {
  side: HillsLimit["side"];
  columns: number;
  xAt: (column: number) => number;
  /** The lines of the water, from the crest down, half a gap apart; and how dark each one is. */
  rows: Float32Array[];
  shades: Float32Array[];
};

export function seaPlate(picture: HillsPicture, frame: PlateFrame): Plate {
  const sea = seaOf(seaForm(picture, frame), picture.limit?.side ?? "above");
  const { window, limitY, series } = sea;
  const water = new Lines();
  drawSky(water, sea);
  drawWater(water, sea);
  const foam = new Lines();
  if (limitY !== null) {
    if (sea.side === "above") {
      drawFoam(foam, sea, limitY);
      drawClaws(foam, sea, limitY);
    } else drawSpray(foam, sea, limitY);
  }
  drawCrest(foam, sea);
  if (limitY !== null) drawLimit(foam, sea, limitY, frame);
  const spots = series.readings.filter((spot) => spot !== null);
  const worst = spots.reduce<Spot | null>(
    (best, spot) =>
      !best || (sea.side === "above" ? spot.y < best.y : spot.y > best.y) ? spot : best,
    null,
  );
  return {
    setting: {
      window,
      fade: fadeOf(frame, window, { bottom: 74, arc: 12, rag: 44 }),
      quiet: quietOf(frame),
      finest: 2.3,
      madeFor: "light",
      peaks: false,
    },
    focus: { x: worst?.x ?? window.x + window.w / 2, y: limitY ?? sea.base },
    layers: () => [water, foam],
    ...STILL,
  };
}

/* The form of the water -------------------------------------------------------------------------- */

function seaOf(form: SeriesForm, side: HillsLimit["side"]): Sea {
  const { window, series } = form;
  const columns = Math.ceil(window.w / STEP / DRAWN) * DRAWN + 1;
  const xAt = (i: number) => window.x + (i / (columns - 1)) * window.w;
  const crest = Float32Array.from({ length: columns }, (_, i) => series.yAt(xAt(i)));
  const rows: Float32Array[] = [crest];
  const count = Math.ceil((window.y + window.h - highest(crest, Math.max)) / HALF) + 4;
  let now: Float32Array = crest;
  for (let k = 1; k <= count; k++) {
    const before = now;
    now = soften(below(now), (0.5 + 0.16 * k) / (STEP * STEP));
    // Two lines never touch, also where the soft line cuts a corner.
    for (let i = 0; i < columns; i++) {
      now[i] = Math.max(now[i] as number, (before[i] as number) + GAP * 0.16);
    }
    rows.push(now);
  }
  const calmed = rows.map((row, k) => {
    const calm = smooth(0.3, 1, k / count) * 0.8;
    if (calm === 0) return row;
    const level = row.reduce((sum, y) => sum + y, 0) / columns;
    // Deep water rolls a little.
    const loose = smooth(3, 26, k) * 1.7;
    return row.map(
      (y, i) =>
        mix(y, level, calm) +
        loose * (Math.sin(i * 0.031 + k * 0.12) + 0.6 * Math.sin(i * 0.014 + k * 0.07)),
    );
  });
  return { ...form, side, columns, xAt, rows: calmed, shades: shadesOf(calmed, columns) };
}

const highest = (row: Float32Array, of: (a: number, b: number) => number) =>
  row.reduce((best, y) => of(best, y));

/** The line that stays half a gap below another one, measured across it and not straight down. */
function below(row: Float32Array): Float32Array {
  const reach = Math.floor(HALF / STEP);
  const last = row.length - 1;
  return row.map((y, i) => {
    let low = y + HALF;
    for (let j = -reach; j <= reach; j++) {
      const at = row[clamp(i + j, 0, last)] as number;
      low = Math.max(low, at + Math.sqrt(HALF * HALF - (j * STEP) ** 2));
    }
    return low;
  });
}

/** Rounds the corners where two sides of a wave meet. The variance is in columns. */
function soften(row: Float32Array, variance: number): Float32Array {
  const reach = Math.ceil(Math.sqrt(variance) * 2.8);
  const weights = Array.from({ length: reach + 1 }, (_, i) => Math.exp((-i * i) / (2 * variance)));
  const total = weights.reduce((sum, weight) => sum + 2 * weight, -1);
  const last = row.length - 1;
  const next = new Float32Array(row.length);
  for (let i = 0; i <= last; i++) {
    let sum = row[i] as number;
    for (let j = 1; j <= reach; j++) {
      const a = row[Math.max(0, i - j)] as number;
      const b = row[Math.min(last, i + j)] as number;
      sum += (a + b) * (weights[j] as number);
    }
    next[i] = sum / total;
  }
  return next;
}

/**
 * How dark each line is, from 0 to 1. The shade starts on the steep side of the crest. It flows down
 * with the water, moves to the lee side and spreads, so each wave has one large dark shape.
 */
function shadesOf(rows: readonly Float32Array[], columns: number): Float32Array[] {
  let flow: Float32Array = new Float32Array(columns);
  // Low waves have a dark side too.
  const crest = rows[0] as Float32Array;
  const steepest = crest.reduce((most, _, i) => Math.max(most, slopeOf(crest, i)), 0);
  const gain = steepest > 0.05 ? clamp(0.8 / steepest, 1, 2.4) : 1;
  return rows.map((row, k) => {
    const shade = new Float32Array(columns);
    for (let i = 0; i < columns; i++) {
      const slope =
        ((row[Math.min(columns - 1, i + 2)] as number) - (row[Math.max(0, i - 2)] as number)) /
        (4 * STEP);
      shade[i] = Math.max(
        smooth(0.02, 0.95, slope * gain),
        (flow[Math.max(0, i - 1)] as number) * 0.972,
      );
    }
    flow = soften(shade, 6 + k * 0.9);
    const deep = 1 - smooth(0.35, 0.95, k / (rows.length - 1));
    return shade.map((one) => one * deep);
  });
}

/* The water ------------------------------------------------------------------------------------- */

function drawWater(lines: Lines, { rows, shades, columns, xAt, side, limitY }: Sea): void {
  for (let k = 2; k < rows.length; k += 2) {
    const [row, shade] = [rows[k] as Float32Array, shades[k] as Float32Array];
    const [before, next] = [rows[k - 2], rows[k + 2]];
    const deep = k / (rows.length - 1);
    const own = chance(k, 111);
    lines.begin("tone", "tone", { rank: rankOf(k / 2) + 1, seed: own });
    for (let i = 0; i < columns; i += DRAWN) {
      const [x, y] = [xAt(i), row[i] as number];
      const slope = slopeOf(row, i);
      // The room of a line, across it: on a steep side the lines come close together.
      const room =
        ((next?.[i] ?? y + GAP) - (before?.[i] ?? y - GAP)) / 2 / Math.sqrt(1 + slope * slope);
      const steep = shade[i] as number;
      const slow = smooth(0.15, 1.6, -slope);
      // Light runs along the lines: long strokes with gaps, except on the steep side.
      const run = noise(x / 62 + own * 9, k * 0.41) + 0.4 * noise(x / 21, k * 0.9);
      const middle = 0.43 + 0.05 * deep;
      const light = middle - (middle - 0.03) * steep ** 0.7 + 0.06 * slow + 0.05 * run;
      const thin = -0.36 + 0.24 * slow + 0.42 * deep;
      const stroke = mix(smooth(thin, thin + 0.62, run), 1, steep);
      const over = side === "above" && limitY !== null ? smooth(-0.9, 0.9, limitY - y) : 0;
      lines.add(x, y, clamp(room, 0.1, GAP * 1.35), light, stroke * (1 - over));
    }
    lines.end();
  }
}

/** Few long lines low in the sky, behind the waves. */
function drawSky(lines: Lines, { window, base, limitY, rows, columns }: Sea): void {
  const { x: left, w, h } = window;
  const crest = rows[0] as Float32Array;
  const count = 6;
  const low = base - h * 0.045;
  const top = Math.min((limitY ?? base) + 6, base - h * 0.2);
  for (let k = 0; k < count; k++) {
    const at = mix(top, low, (k / (count - 1)) ** 0.8);
    lines.begin("rule", "ink", { seed: chance(k, 113) });
    for (let px = 0; px <= w; px += 4) {
      const y = at + noise(px / 90, k * 5.1) * 1.6;
      const run = noise(px / 118 + k * 3.7, k * 1.9) + 0.3 * noise(px / 47, k * 2.3);
      const air = (crest[Math.round((px / w) * (columns - 1))] as number) - y;
      lines.add(left + px, y, 1.05, smooth(0.02, 0.55, run) * smooth(2, 9, air));
    }
    lines.end();
  }
}

/** The data, in one line: in the accent ink where it is on the wrong side of the limit. */
function drawCrest(lines: Lines, sea: Sea): void {
  const { series, window, side, limitY } = sea;
  const isWrong = (y: number) => limitY !== null && isBeyond(side, limitY, y);
  for (const [from, to] of series.bridges) {
    lines.begin("rule", "ink", { hold: 1 });
    lines.add(from.x, from.y, 0.9, 1);
    lines.add(to.x, to.y, 0.9, 1);
    lines.end();
  }
  for (const stretch of series.stretches) {
    const wide = (index: number) => {
      const slope = slopeAt(stretch, index);
      const steep = smooth(0.02, 0.95, slope);
      const wide = isWrong((stretch[index] as Spot).y) ? 1.5 + 0.7 * steep : 0.85 + 1.45 * steep;
      // A needle is thin, so its two sides stay apart.
      return wide - 0.6 * smooth(5, 14, Math.abs(slope));
    };
    const [first, last] = [stretch[0] as Spot, stretch.at(-1) as Spot];
    // The data is whole, also where the picture around it ends.
    lines.begin("rule", isWrong(first.y) ? "accent" : "ink", { hold: 1 });
    if (first.x <= window.x) lines.add(first.x - 4, first.y, wide(0), 1);
    stretch.forEach((spot, index) => {
      const before = stretch[index - 1];
      if (before && limitY !== null && isWrong(before.y) !== isWrong(spot.y)) {
        const t = (limitY - before.y) / (spot.y - before.y);
        const x = mix(before.x, spot.x, t);
        lines.add(x, limitY, wide(index), 1);
        lines.end();
        lines.begin("rule", isWrong(spot.y) ? "accent" : "ink", { hold: 1 });
        lines.add(x, limitY, wide(index), 1);
      }
      lines.add(spot.x, spot.y, wide(index), 1);
    });
    if (last.x >= window.x + window.w - 0.5) {
      lines.add(last.x + 4, last.y, wide(stretch.length - 1), 1);
    }
    lines.end();
  }
  for (const spot of series.alone) dot(lines, isWrong(spot.y) ? "accent" : "ink", spot, 2.6);
}

/* The foam -------------------------------------------------------------------------------------- */

/** Is a height on the wrong side of the limit? A smaller `y` is a higher value. */
const isBeyond = (side: HillsLimit["side"], limitY: number, y: number) =>
  side === "above" ? y < limitY : y > limitY;

function drawLimit(lines: Lines, { window }: Sea, limitY: number, frame: PlateFrame): void {
  const right = window.x + window.w;
  // Beside words the line ends in a point. On a card it runs from edge to edge.
  const open = frame.place === "side" ? 46 : 0;
  lines.begin("rule", "accent", { hold: 1 });
  for (let x = window.x - 4; x <= right + 4; x += 6) {
    lines.add(x, limitY, 1.6, open ? smooth(right - 2, right - open, x) : 1);
  }
  lines.end();
}

/** Dense lines in the part of a wave that is over the limit. */
function drawFoam(lines: Lines, { rows, shades, columns, xAt }: Sea, limitY: number): void {
  for (let k = 1; k < rows.length; k++) {
    const row = rows[k] as Float32Array;
    if (highest(row, Math.min) > limitY) return;
    const [before, next] = [rows[k - 1] as Float32Array, rows[k + 1]];
    lines.begin("cover", "accent", { rank: rankOf(k), seed: chance(k, 111) });
    for (let i = 0; i < columns; i += DRAWN) {
      const y = row[i] as number;
      const slope = slopeOf(row, i);
      const room =
        ((next?.[i] ?? y + HALF) - (before[i] as number)) / 2 / Math.sqrt(1 + slope * slope);
      const cover = mix(0.5, 0.74, shades[k]?.[i] as number);
      lines.add(xAt(i), y, clamp(room, 0.1, 2.4), cover, smooth(-0.9, 0.9, limitY - y));
    }
    lines.end();
  }
}

/** For a limit from below: lines that hang between the limit and the water that is too low. */
function drawSpray(lines: Lines, sea: Sea, limitY: number): void {
  const { rows, columns, xAt } = sea;
  const crest = rows[0] as Float32Array;
  const deepest = highest(crest, Math.max) - limitY;
  const known = Array.from({ length: columns }, (_, i) => knownAt(sea, xAt(i)));
  const count = Math.ceil(deepest / HALF);
  for (let k = 1; k <= count; k++) {
    lines.begin("cover", "accent", { rank: rankOf(k), seed: chance(k, 111) });
    for (let i = 0; i < columns; i += DRAWN) {
      const deep = (crest[i] as number) - limitY;
      // The lines of the spray follow the water, and near the limit they are level.
      const y = limitY + k * HALF * mix(1, clamp(deep / deepest, 0, 1), 0.35);
      const inside = (known[i] as number) * smooth(0, 2.2, (crest[i] as number) - 1.6 - y);
      const run = noise(xAt(i) / 40, k * 0.6);
      lines.add(xAt(i), y, HALF, 0.5 + 0.2 * run, inside);
    }
    lines.end();
  }
}

/** 1 where the data has a line at `x`, 0 in a gap. It tapers before the gap starts. */
function knownAt({ series, window }: Sea, x: number): number {
  let known = 0;
  for (const stretch of series.stretches) {
    const [from, to] = [(stretch[0] as Spot).x, (stretch.at(-1) as Spot).x];
    if (x < from || x > to) continue;
    const start = from <= window.x ? 1 : smooth(0, 14, x - from);
    known = start * (to >= window.x + window.w - 0.5 ? 1 : smooth(0, 14, to - x));
  }
  return known;
}

/** `over`: how far its claws can hang past its end, in px. */
type Wave = { from: number; to: number; x: number; y: number; over: number };

/** The claws of the highest wave hang this far over the fall. */
const HANG = 6;

/** The parts of the crest over the limit, each with its top. */
function wavesOver({ series }: Sea, limitY: number): Wave[] {
  const waves: Wave[] = [];
  for (const stretch of series.stretches) {
    let open: Wave | null = null;
    stretch.forEach(({ x, y }, index) => {
      if (y >= limitY) {
        open = null;
        return;
      }
      if (!open) {
        const before = stretch[index - 1];
        open = { from: before ? before.x : x, to: x, x, y, over: 0 };
        waves.push(open);
      }
      const next = stretch[index + 1];
      open.to = next ? next.x : x;
      if (y < open.y) Object.assign(open, { x, y });
    });
  }
  const top = waves.reduce<Wave | null>(
    (best, wave) => (best && best.y <= wave.y ? best : wave),
    null,
  );
  if (top) top.over = HANG;
  return waves;
}

/**
 * The lip of a wave over the limit: claws of foam along the crest. On the slow side they are a short
 * fringe. At the top and on the steep side they grow, bend over and fall. None of them goes over the
 * top of its wave or under the limit. Only on the highest wave they hang a little past its end.
 */
function drawClaws(lines: Lines, sea: Sea, limitY: number): void {
  const { yAt } = sea.series;
  let count = 0;
  for (const wave of wavesOver(sea, limitY)) {
    const size = clamp((limitY - wave.y) / 30, 0, 1.5);
    // Only a wave that falls has a lip.
    if (size >= 0.3 && yAt(wave.x + 12) - wave.y > 1.5) {
      for (let i = 0; i < 5; i++) {
        const x = wave.x + (i - 0.6) * 2.3 * size;
        if (x < wave.from || x > wave.to || yAt(x) > limitY - 3) continue;
        const sway = Math.sin(i * 0.8 + wave.x * 0.1);
        claw(lines, wave, limitY, {
          x: x - 0.6,
          y: yAt(x) + 0.8,
          slope: -0.1 + i * 0.16,
          size: 15 * size * (1 - 0.13 * i),
          steep: 0.62,
          sway,
        });
      }
    }
    let nextAt = 1;
    let travelled = 0;
    let last: Spot = { x: wave.from, y: limitY };
    for (let x = wave.from; x <= wave.to; x += 0.5) {
      const y = yAt(x);
      travelled += Math.hypot(x - last.x, y - last.y);
      last = { x, y };
      if (y > limitY - 0.6 || travelled < nextAt) continue;
      count++;
      const slope = (yAt(x + 0.8) - yAt(x - 0.8)) / 1.6;
      const steep = smooth(-1.4, 0.9, slope);
      nextAt = travelled + mix(2.6, 3.7, steep);
      claw(lines, wave, limitY, {
        x,
        y,
        slope: Math.atan(slope),
        size:
          mix(3.6, 13, steep) *
          // Calm water has no lip.
          smooth(0, 0.35, Math.abs(slope)) *
          mix(0.45, 1, smooth(0, 22, limitY - y)) *
          mix(0.62, 1.15, chance(count, 115)),
        steep,
        sway: Math.sin(count * 0.9),
      });
    }
  }
}

/** One claw: thick where it leaves the water, bent over, with a point at its end. */
function claw(
  lines: Lines,
  wave: Wave,
  limitY: number,
  at: { x: number; y: number; slope: number; size: number; steep: number; sway: number },
): void {
  const { slope, size, steep, sway } = at;
  const parts = 9;
  // It bends to the right, and it ends where its wave ends.
  const long = Math.min(size, (wave.to - at.x) * 1.1 + 1 + wave.over * 1.6);
  if (long < 1.5) return;
  const length = long / parts;
  // Near the top of its wave a claw starts level, so none stands higher than the data.
  const lift = Math.min(mix(0.5, 1.25, steep), Math.max(0, at.y - wave.y) / (long * 0.3));
  let turn = slope - lift + sway * 0.06;
  let [x, y] = [at.x, at.y];
  lines.begin("rule", "accent");
  for (let i = 0; i <= parts; i++) {
    const t = i / parts;
    lines.add(
      clamp(x, wave.from, wave.to + wave.over),
      clamp(y, wave.y - 0.5, limitY - 0.4),
      (1 + long * 0.17) * (1 - t) ** 0.75,
      1,
    );
    x += Math.cos(turn) * length;
    y += Math.sin(turn) * length;
    turn += mix(0.1, 0.3, steep) * (0.5 + 1.3 * t);
  }
  lines.end();
}

const slopeOf = (row: Float32Array, i: number) =>
  ((row[Math.min(row.length - 1, i + DRAWN)] as number) - (row[Math.max(0, i - DRAWN)] as number)) /
  (2 * DRAWN * STEP);

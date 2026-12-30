import { clamp, num, outline, type StrokePoint, smooth, swell } from "./stroke";

/**
 * A test as a ring with one mark for each case: a disc, or a thin tick when they are many. A large
 * test has a tick for each equal share of its cases. Waves go out around it. The count of the cases
 * that pass stands in the middle.
 */

export type RingCase = "pass" | "fixed" | "fail";

export type RingBox = {
  w: number;
  h: number;
  cx: number;
  cy: number;
  /** The radius of all of it, without the waves. */
  outer: number;
  /** A stretch with words in it: no wave goes there. */
  clear?: { from: number; to: number };
};

export type RingMark = { state: RingCase; x: number; y: number; turn: number };

export type Ring = {
  marks: RingMark[];
  /** The radius of a disc; null when the marks are ticks. */
  disc: number | null;
  /** The lines on a disc, around its own middle: the same for each. */
  hatch: string;
  /** A tick, around its own middle, upright. */
  tick: string;
  /** The room in the middle. */
  inner: number;
  waves: string;
  collar: string;
};

/** Over this many cases a disc is too small to see. */
export const DISCS = 40;
/** Over this many ticks one touches the next. */
export const TICKS = 120;
/** A disc of a test with few cases stays a bead of the ring. */
const WIDEST = 0.17;
/** The waves of a narrow card; a wide one has more, not only wider gaps. */
const WAVES = { least: 22, most: 44, apart: 9 };

export function ring({ cases, box }: { cases: readonly RingCase[]; box: RingBox }): Ring {
  const { cx, cy, outer } = box;
  const count = cases.length;
  const ticks = count > DISCS;
  const share = ticks ? 0.09 : Math.min(WIDEST, Math.sin(Math.PI / Math.max(3, count)) * 0.88);
  const R = outer / (1 + share);
  const r = R * share;
  const marks = fewer(cases, TICKS).map((state, index) => {
    const turn = -Math.PI / 2 + (index / Math.min(count, TICKS)) * Math.PI * 2;
    return { state, x: cx + Math.cos(turn) * R, y: cy + Math.sin(turn) * R, turn };
  });
  // Between two discs the lines come in; around ticks, and around beads far apart, they are round.
  const lobes = !ticks && count >= 12 ? count : 0;
  const touch = Math.min(1, 24 / Math.max(1, lobes));
  const line = (far: number, dip: number, steps: number, width: (turn: number) => number) =>
    Array.from({ length: steps + 1 }, (_, i): StrokePoint => {
      const part = i / steps;
      const turn = part * Math.PI * 2 - Math.PI / 2;
      const lobe = lobes ? (1 - Math.cos(part * lobes * Math.PI * 2)) / 2 : 0;
      const at = far - lobe * dip * touch;
      return { x: cx + Math.cos(turn) * at, y: cy + Math.sin(turn) * at, w: width(turn) };
    });
  return {
    marks,
    disc: ticks ? null : r,
    hatch: ticks ? "" : discHatch(r),
    tick: ticks
      ? outline([-1, 0, 1].map((at) => ({ x: at * r, y: 0, w: at === 0 ? 1.7 : 1 })))
      : "",
    inner: R - r - 9,
    waves: waves(box, R + r, r, line),
    collar:
      outline(line(R - r - 4, -r * 0.5, 160, () => 1.1)) +
      outline(line(R - r - 7.6, -r * 0.2, 160, () => 0.5)),
  };
}

/** At most `most` marks, in the shares of the cases: a state that some case has keeps a mark. */
export function fewer(cases: readonly RingCase[], most: number): readonly RingCase[] {
  if (cases.length <= most) return cases;
  const states = [...new Set(cases)];
  const sizes = states.map((state) => {
    const of = cases.filter((item) => item === state).length;
    return Math.max(1, Math.round((of / cases.length) * most));
  });
  // What the rounding gives too many or too few, the largest state takes.
  const largest = sizes.indexOf(Math.max(...sizes));
  sizes[largest] = (sizes[largest] ?? 0) + most - sizes.reduce((sum, size) => sum + size, 0);
  return states.flatMap((state, index) => Array.from({ length: sizes[index] ?? 0 }, () => state));
}

/** Lines that go out from the ring to the sides, wide and thin as clouds pass. */
function waves(
  { w, h, cx, clear }: RingBox,
  edge: number,
  r: number,
  line: (far: number, dip: number, steps: number, width: (turn: number) => number) => StrokePoint[],
): string {
  // The farther side of the box is where the last lines end.
  const reach = Math.max(cx, w - cx) - edge;
  const count = Math.round(clamp(reach / WAVES.apart, WAVES.least, WAVES.most));
  let path = "";
  for (let k = 0; k < count; k++) {
    const t = k / count;
    const away = 5 + k * 4.2 + Math.max(0, reach - count * 4.2) * t ** 2;
    const points = line(edge + away, r * Math.exp(-away / 24), 240, (turn) => {
      const cloud = Math.sin(turn * 3 + k * 0.42) * 0.5 + Math.sin(turn * 2 - k * 0.23 + 1) * 0.5;
      return k === 0 ? 1.5 : (0.62 + 1.1 * smooth(-0.35, 0.9, cloud)) * (1 - 0.62 * t);
    });
    // Around the ring and back over its top: the first point is on the side, never in view twice.
    const turned = [...points.slice(0, -1), ...points.slice(0, 1)];
    path += swell(
      turned.map((point) => ({
        ...point,
        w:
          point.w *
          smooth(0, 16, point.y) *
          smooth(h, h - 16, point.y) *
          (clear && point.x > clear.from - 14 && point.x < clear.to + 14 ? 0 : 1),
      })),
      { least: 14 },
    );
  }
  return path;
}

/** The lines on a disc, as on a small globe: they swell at one side. */
export function discHatch(r: number): string {
  const rows = Math.max(3, Math.round((r * 2) / 3));
  let path = "";
  for (let k = 1; k < rows; k++) {
    const v = -1 + (2 * k) / rows;
    const half = Math.sqrt(1 - v * v) * r * 0.98;
    path += outline(
      Array.from({ length: 9 }, (_, j) => {
        const u = -1 + (2 * j) / 8;
        return {
          x: u * half,
          y: v * r + (1 - u * u) * r * 0.2,
          w: 0.25 + 1.05 * smooth(-0.6, 1, u * 0.75 + v * 0.45) * (1 - u ** 6),
        };
      }),
    );
  }
  return path;
}

/** Where a mark stands, for an SVG `transform`. */
export const markAt = ({ x, y, turn }: RingMark, turned = false): string =>
  `translate(${num(x)} ${num(y)})${turned ? ` rotate(${num((turn * 180) / Math.PI)})` : ""}`;

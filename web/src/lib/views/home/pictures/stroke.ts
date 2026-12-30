/**
 * The lines of a card's picture, as SVG paths. A line is a closed shape, so it swells and tapers as
 * an engraved line does: one width from end to end reads as a wireframe. Pure: the same points give
 * the same path.
 */

/** A point of a line, and how wide the line is there. */
export type StrokePoint = { x: number; y: number; w: number };

/** Under this width a line is too thin to see. */
const SEEN = 0.3;
/** How far a line may leave its exact points, in px, for a shorter path. */
const TOLERANCE = 0.14;

export const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));

/** 0 at `from`, 1 at `to`, eased between them; they can be in either order. */
export function smooth(from: number, to: number, value: number): number {
  const t = clamp((value - from) / (to - from));
  return t * t * (3 - 2 * t);
}

/** One decimal, with no zero before the point. */
export const num = (value: number): string => {
  const text = String(Math.round(value * 10) / 10 || 0);
  return text.replace(/^(-?)0\./, "$1.");
};

/**
 * A line that shows only where it has a width: each part that is long enough, tapered at both ends.
 * A part shorter than `least` px is left out: it reads as dirt, not as a line.
 */
export function swell(points: readonly StrokePoint[], { least = 26 } = {}): string {
  const parts: StrokePoint[][] = [];
  let part: StrokePoint[] = [];
  const end = () => {
    const [first, last] = [part[0], part.at(-1)];
    if (first && last && Math.hypot(last.x - first.x, last.y - first.y) >= least) parts.push(part);
    part = [];
  };
  for (const point of points) {
    if (point.w >= SEEN) part.push(point);
    else end();
  }
  end();
  return parts.map((one) => outline(tapered(one))).join("");
}

/** The closed shape around a line. */
export function outline(points: readonly StrokePoint[]): string {
  const kept = simplified(points);
  const [left, right]: [number[][], number[][]] = [[], []];
  kept.forEach((point, index) => {
    const a = kept[Math.max(0, index - 1)] as StrokePoint;
    const b = kept[Math.min(kept.length - 1, index + 1)] as StrokePoint;
    const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = (-(b.y - a.y) / long) * (point.w / 2);
    const ny = ((b.x - a.x) / long) * (point.w / 2);
    left.push([point.x + nx, point.y + ny]);
    right.push([point.x - nx, point.y - ny]);
  });
  return polygon([...left, ...right.reverse()]);
}

/** A closed shape through its corners, each written from the one before it: half the text. */
export function polygon(corners: readonly (readonly number[])[]): string {
  const tenths = corners.map((corner) => corner.map((value) => Math.round(value * 10)));
  let path = "";
  tenths.forEach(([x = 0, y = 0], index) => {
    const [fromX = 0, fromY = 0] = index === 0 ? [0, 0] : (tenths[index - 1] as number[]);
    const [dx, dy] = [num((x - fromX) / 10), num((y - fromY) / 10)];
    path += `${index === 0 ? "M" : index === 1 ? "l" : dx.startsWith("-") ? "" : " "}${dx}${dy.startsWith("-") ? "" : " "}${dy}`;
  });
  return path ? `${path}Z` : "";
}

/** The ends of a line go to nothing over the first and the last px of it. */
function tapered(points: readonly StrokePoint[]): StrokePoint[] {
  const taper = 18;
  const lengths: number[] = [];
  points.forEach((point, index) => {
    const before = points[index - 1];
    lengths.push(
      before ? (lengths[index - 1] ?? 0) + Math.hypot(point.x - before.x, point.y - before.y) : 0,
    );
  });
  const whole = lengths.at(-1) ?? 0;
  return points.map((point, index) => {
    const at = lengths[index] ?? 0;
    return { ...point, w: point.w * clamp(0.12 + Math.min(at, whole - at) / taper) };
  });
}

/** The points that matter: the others stand on the line between their neighbours. */
function simplified(points: readonly StrokePoint[]): StrokePoint[] {
  const keep = new Set([0, points.length - 1]);
  const spans: [number, number][] = [[0, points.length - 1]];
  for (let span = spans.pop(); span; span = spans.pop()) {
    const [from, to] = span;
    const [a, b] = [points[from], points[to]];
    if (!a || !b || to - from < 2) continue;
    const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    let [worst, at] = [TOLERANCE, -1];
    for (let index = from + 1; index < to; index++) {
      const p = points[index] as StrokePoint;
      const along = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / long ** 2;
      const off = Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / long;
      const thin = Math.abs(p.w - (a.w + (b.w - a.w) * clamp(along)));
      const miss = Math.max(off, thin * 0.6);
      if (miss > worst) [worst, at] = [miss, index];
    }
    if (at < 0) continue;
    keep.add(at);
    spans.push([from, at], [at, to]);
  }
  return points.filter((_, index) => keep.has(index));
}

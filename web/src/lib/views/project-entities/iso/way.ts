import type { PlacedLine } from "./places";
import { piecesOf } from "./places";
import type { FloorPoint } from "./project";
import { PLATE } from "./sizes";
import type { Corner } from "./street";

/** A line as a row of short straight steps: a point can move along it, and the pointer can find it. */

export interface WayPoint extends FloorPoint {
  z: number;
  /** Its distance from the start of the line. */
  far: number;
}

export type Way = readonly WayPoint[];

/** A round corner has this many steps. */
const CORNER = 6;

export function wayOf(line: PlacedLine): Way {
  const { first, floor, second } = piecesOf(line);
  const steps: WayPoint[] = [];
  for (const [corners, z] of [
    [first, PLATE.high],
    [floor, 0],
    [second, PLATE.high],
  ] as const)
    for (const { u, v } of rounded(corners ?? [])) {
      const before = steps.at(-1);
      // At the edge of a plate the line goes straight down, and this way has a length too.
      const far = before
        ? before.far + Math.hypot(u - before.u, v - before.v) + Math.abs(z - before.z)
        : 0;
      steps.push({ u, v, z, far });
    }
  return steps;
}

export const lengthOf = (way: Way): number => way.at(-1)?.far ?? 0;

/** The place at a distance from the start. */
export function placeOn(way: Way, far: number): FloorPoint & { z: number } {
  let [low, high] = [0, way.length - 1];
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (way[middle]!.far <= far) low = middle;
    else high = middle;
  }
  const [a, b] = [way[low]!, way[high]!];
  const share = b.far > a.far ? Math.min(1, Math.max(0, (far - a.far) / (b.far - a.far))) : 0;
  return {
    u: a.u + (b.u - a.u) * share,
    v: a.v + (b.v - a.v) * share,
    z: a.z + (b.z - a.z) * share,
  };
}

/** One way goes over the other one. */
export function crosses(a: Way, b: Way): boolean {
  return a
    .slice(1)
    .some((end, i) => b.slice(1).some((other, j) => cross(a[i]!, end, b[j]!, other)));
}

/** The place at the distance `far` from one point in the direction of another one. */
export function towards(from: FloorPoint, to: FloorPoint, far: number): FloorPoint {
  const long = Math.hypot(to.u - from.u, to.v - from.v) || 1;
  return { u: from.u + ((to.u - from.u) * far) / long, v: from.v + ((to.v - from.v) * far) / long };
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** The corners of a line, with some more points on the quarter circle of each round one. */
function rounded(corners: readonly Corner[]): FloorPoint[] {
  return corners.flatMap((corner, at) => {
    const [before, after] = [corners[at - 1], corners[at + 1]];
    if (!corner.bend || !before || !after) return [corner];
    const [a, b] = [towards(corner, before, corner.bend), towards(corner, after, corner.bend)];
    return Array.from({ length: CORNER + 1 }, (_, step) => {
      const turn = (step / CORNER) * (Math.PI / 2);
      const [out, into] = [1 - Math.sin(turn), 1 - Math.cos(turn)];
      return {
        u: corner.u + (a.u - corner.u) * out + (b.u - corner.u) * into,
        v: corner.v + (a.v - corner.v) * out + (b.v - corner.v) * into,
      };
    });
  });
}

function cross(a: FloorPoint, b: FloorPoint, c: FloorPoint, d: FloorPoint): boolean {
  const side = (p: FloorPoint, q: FloorPoint, r: FloorPoint) =>
    (q.u - p.u) * (r.v - p.v) - (q.v - p.v) * (r.u - p.u);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

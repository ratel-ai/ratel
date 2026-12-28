import type { Box } from "./names";
import type { Block, Places } from "./places";
import { type Axes, onFloor, onScreen, type Point } from "./project";
import { BLOCK } from "./sizes";
import type { Way } from "./way";

/**
 * What is under the pointer. A block, its name and the space between them belong to one system. A
 * line is easier to find than it is wide.
 */

/** One frame of the map: the camera and the places. The axes are the ones of a zoom of 1. */
export interface Scene extends Point {
  axes: Axes;
  zoom: number;
  parts: readonly Places[];
  origins: readonly Point[];
}

/** The pointer finds a block and a line at this distance from its edge, in px. */
const NEAR = { block: 3, line: 5 } as const;

/** The id of a system or of a line, or null. `names` are the boxes of the names that show. */
export function hitAt(
  scene: Scene,
  names: ReadonlyMap<string, Box>,
  ways: ReadonlyMap<string, Way>,
  { x, y }: Point,
): string | null {
  const { axes, zoom, parts, origins } = scene;
  const spots = origins.map((origin) => ({
    x: (x - scene.x) / zoom - origin.x,
    y: (y - scene.y) / zoom - origin.y,
  }));
  let front: Block | null = null;
  parts.forEach(({ blocks }, at) => {
    for (const block of blocks)
      if (
        isOnBlock(block, axes, spots[at]!, NEAR.block / zoom) &&
        (!front || block.u + block.v > front.u + front.v)
      )
        front = block;
  });
  if (front) return (front as Block).id;

  for (const [at, { blocks }] of parts.entries())
    for (const block of blocks) {
      const name = names.get(block.id);
      if (!name || y < name.y || y > name.y + name.h) continue;
      const middle = onScreen(axes, block.u, block.v, block.z + block.high / 2);
      const own = scene.x + zoom * (origins[at]!.x + middle.x);
      if (x >= Math.min(own, name.x) && x <= Math.max(own, name.x + name.w)) return block.id;
    }

  let [found, least]: [string | null, number] = [null, NEAR.line / zoom];
  parts.forEach(({ lines }, at) => {
    for (const { id, width } of lines) {
      const far = distanceTo(ways.get(id) ?? [], axes, spots[at]!) - width / 2;
      if (far <= least) [found, least] = [id, far];
    }
  });
  return found;
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** A block covers all that lies between its ground and its top. */
function isOnBlock({ u, v, z, side, high }: Block, axes: Axes, spot: Point, near: number): boolean {
  const half = side / 2 + near;
  const corner = side * BLOCK.corner;
  return [0, high / 2, high].some((up) => {
    const at = onFloor(axes, spot.x, spot.y + (z + up) * axes.z);
    const [du, dv] = [Math.abs(at.u - u), Math.abs(at.v - v)];
    if (du > half || dv > half) return false;
    const [cu, cv] = [du - half + corner, dv - half + corner];
    return cu <= 0 || cv <= 0 || Math.hypot(cu, cv) <= corner;
  });
}

/** The distance on the floor from the pointer to a line. The pointer is as high as the line is. */
function distanceTo(way: Way, axes: Axes, spot: Point): number {
  let least = Number.POSITIVE_INFINITY;
  way.slice(1).forEach((b, at) => {
    const a = way[at]!;
    if (a.z !== b.z) return;
    const own = onFloor(axes, spot.x, spot.y + a.z * axes.z);
    const [du, dv] = [b.u - a.u, b.v - a.v];
    const long = du * du + dv * dv;
    const share =
      long > 0 ? Math.min(1, Math.max(0, ((own.u - a.u) * du + (own.v - a.v) * dv) / long)) : 0;
    least = Math.min(least, Math.hypot(own.u - a.u - du * share, own.v - a.v - dv * share));
  });
  return least;
}

import type { FixCardVisual } from "@/lib/views/fix-requests/card-visual";
import { type FixRing, moonOfCase } from "../pictures/fix-ring";
import type { PlateFrame } from "./frame";
import { platePoints } from "./points";

/**
 * The names beside a wide ring: the cases that pass only with the fix, each at the height of its
 * moon, or as near to it as the names around it let it. Pure, in CSS px of the picture.
 */

export type RingName = { name: string; side: "left" | "right"; x: number; y: number };

/** The height of a name with its space, in px. */
export const NAME_LINE = 24;
/** The first line of the card is over the names, and the end of the picture under them. */
const HIGHEST = 58;
const LOWEST = 14;
/** From the middle of the moons to the names. */
const BESIDE = 21;

export function repairedNames(
  test: NonNullable<FixCardVisual["eval"]>,
  ring: FixRing,
  frame: PlateFrame,
): RingName[] {
  const points = platePoints(ring, frame);
  const { centre } = points;
  if (!centre) return [];
  const places = test.cells.flatMap(({ name, state }, index) => {
    if (state !== "fixed") return [];
    const moon = moonOfCase(test, index);
    const at = moon === null ? null : points.moonAt(moon);
    return at ? [{ name, x: at.x, y: at.y }] : [];
  });
  const reach = Math.max(...places.map(({ x, y }) => Math.hypot(x - centre.x, y - centre.y)));
  const [top, foot] = [HIGHEST, frame.height - LOWEST];
  const most = Math.floor((foot - top) / NAME_LINE) + 1;
  return (["left", "right"] as const).flatMap((side) => {
    const own = places
      .filter(({ x }) => (x < centre.x - 1 ? "left" : "right") === side)
      .sort((a, b) => a.y - b.y)
      .slice(0, most);
    const x = centre.x + (side === "right" ? 1 : -1) * (reach + BESIDE);
    return apart(
      own.map(({ y }) => y),
      top,
      foot,
    ).map((y, at) => ({ name: (own[at] as { name: string }).name, side, x, y }));
  });
}

/** Moves heights apart to a line each, between `top` and `foot`, in their order. */
function apart(wanted: readonly number[], top: number, foot: number): number[] {
  const ys = [...wanted];
  for (let at = 0; at < ys.length; at++) {
    ys[at] = Math.max(ys[at] as number, at === 0 ? top : (ys[at - 1] as number) + NAME_LINE);
  }
  for (let at = ys.length - 1; at >= 0; at--) {
    const last = at === ys.length - 1 ? foot : (ys[at + 1] as number) - NAME_LINE;
    ys[at] = Math.min(ys[at] as number, last);
  }
  return ys;
}

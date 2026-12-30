import type { FixCardVisual } from "@/lib/views/fix-requests/card-visual";
import { type FixRing, moonOfCase } from "../pictures/fix-ring";
import type { PlateFrame, Window } from "./frame";
import { platePoints } from "./points";

/**
 * The names beside a wide ring: the cases that pass only with the fix, each at the height of its
 * moon, or as near to it as the names around it let it. Pure, in CSS px of the picture.
 */

export type RingName = {
  name: string;
  side: "left" | "right";
  x: number;
  y: number;
  /** Not a case: how many more cases there are than places. */
  more?: true;
};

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
    if (!at) return [];
    const side: RingName["side"] = at.x < centre.x - 1 ? "left" : "right";
    return [{ name, side, x: at.x, y: at.y }];
  });
  if (places.length === 0) return [];
  const [top, foot] = [HIGHEST, frame.height - LOWEST];
  const most = Math.floor((foot - top) / NAME_LINE) + 1;
  const left = places.filter(({ side }) => side === "left").slice(0, most);
  // The ring starts at the top and goes to the right, so the first cases are there.
  let right = places.filter(({ side }) => side === "right").slice(0, most);
  const isAll = left.length + right.length === ring.fixed;
  if (!isAll) right = right.slice(0, most - 1);
  const rest = ring.fixed - left.length - right.length;
  const reach = Math.max(...places.map(({ x, y }) => Math.hypot(x - centre.x, y - centre.y)));
  const column = (side: RingName["side"], own: readonly { name: string; y: number }[]) => {
    const x = centre.x + (side === "right" ? 1 : -1) * (reach + BESIDE);
    const lines: Omit<RingName, "x">[] = own
      .map(({ name, y }) => ({ name, side, y }))
      .sort((a, b) => a.y - b.y);
    if (side === "right" && rest > 0) {
      lines.push({ name: `and ${rest} more`, side, y: lines.at(-1)?.y ?? top, more: true });
    }
    const ys = apart(
      lines.map(({ y }) => y),
      top,
      foot,
    );
    return lines.map((line, at) => ({ ...line, x, y: ys[at] as number }));
  };
  return [...column("left", left), ...column("right", right)];
}

/** The places of the names, each to the edge of the picture: nothing small of the sky is there. */
export const placesOfNames = (names: readonly RingName[], { width }: PlateFrame): Window[] =>
  names.map(({ side, x, y }) => ({
    x: side === "right" ? x : 0,
    y: y - NAME_LINE / 2,
    w: side === "right" ? width - x : x,
    h: NAME_LINE,
  }));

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

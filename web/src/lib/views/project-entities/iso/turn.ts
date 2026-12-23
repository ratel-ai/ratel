import { between } from "./above";
import { mix, sum } from "./collections";
import type { View } from "./first-view";
import type { Box } from "./names";
import type { Block, Places } from "./places";
import { type Axes, axesAt, onScreen, type Point } from "./project";
import { boxOf } from "./screen-shapes";

/** The view from the side, the view from above, and all views between them while the camera turns. */

/** The time of the turn, in seconds. */
export const TURN = 0.8;
/** In the middle of the turn the camera is a little farther away, so the map stays in the widget. */
const BACK = 0.16;

export interface Home extends Omit<View, "fits"> {
  /** 1 at both ends of the turn, and less while the camera is farther away. */
  away: number;
}

export function homeAt(
  side: View,
  above: View,
  flat: number,
  { width, height }: { width: number; height: number },
): Home {
  if (flat <= 0) return { ...side, away: 1 };
  if (flat >= 1) return { ...above, away: 1 };
  const axes = axesAt(flat);
  const away = 1 - BACK * Math.sin(Math.PI * flat);
  const zoom = side.zoom * (above.zoom / side.zoom) ** flat * away;
  const [x, y] = [mix(side.x, above.x, flat), mix(side.y, above.y, flat)];
  const parts = side.parts.map((places, at) => between(places, above.parts[at]!, flat));
  // Each part turns around its own middle.
  const origins = parts.map((part, at) => {
    const [middle, a, b] = [middleOf(part, axes), middleIn(side, at), middleIn(above, at)];
    return {
      x: (mix(width / 2, mix(a.x, b.x, flat), away) - x) / zoom - middle.x,
      y: (mix(height / 2, mix(a.y, b.y, flat), away) - y) / zoom - middle.y,
    };
  });
  return { flat, zoom, x, y, away, parts, origins, box: spaceOf(parts, origins, axes) };
}

/** The middle of a block on the screen; null for a system that is not on the map. */
export function screenOf(view: Omit<Home, "away" | "box">, id: string): Point | null {
  const found = blockIn(view, id);
  if (!found) return null;
  const { block, part } = found;
  const { x, y } = onScreen(axesAt(view.flat), block.u, block.v, block.z + block.high / 2);
  const origin = view.origins[part]!;
  return { x: view.x + view.zoom * (origin.x + x), y: view.y + view.zoom * (origin.y + y) };
}

export function blockIn(
  { parts }: Pick<View, "parts">,
  id: string,
): { block: Block; part: number } | null {
  for (const [part, { blocks }] of parts.entries()) {
    const block = blocks.find((one) => one.id === id);
    if (block) return { block, part };
  }
  return null;
}

// — Helpers ——————————————————————————————————————————————————————————————————

function middleIn(view: View, at: number): Point {
  const { x, y } = middleOf(view.parts[at]!, axesAt(view.flat));
  const origin = view.origins[at]!;
  return { x: view.x + view.zoom * (origin.x + x), y: view.y + view.zoom * (origin.y + y) };
}

function middleOf({ blocks }: Places, axes: Axes): Point {
  const all = blocks.map(({ u, v, z }) => onScreen(axes, u, v, z));
  return {
    x: sum(all.map(({ x }) => x)) / all.length,
    y: sum(all.map(({ y }) => y)) / all.length,
  };
}

/** The box around the plates and the blocks: it keeps the turning map in the widget. */
function spaceOf(parts: readonly Places[], origins: readonly Point[], axes: Axes): Box {
  return boxOf(
    parts.map(({ plates, blocks }, at) => {
      const ends = plates.flatMap(({ u, v, w, d }) => [
        { u, v },
        { u: u + w, v },
        { u, v: v + d },
        { u: u + w, v: v + d },
      ]);
      return [...ends, ...blocks].map(({ u, v }) => {
        const { x, y } = onScreen(axes, u, v);
        return { x: origins[at]!.x + x, y: origins[at]!.y + y };
      });
    }),
  );
}

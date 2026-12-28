import { mix } from "./collections";
import type { Block } from "./places";
import { type Axes, onScreen } from "./project";
import { BLOCK } from "./sizes";

/** Where the name of a system stands next to its block, on the screen. */

/** The width of each row of a name, in px. */
export interface WordWidths {
  name: number;
  value: number;
  facts: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NameBox extends Box {
  /** The end of the name next to its block. */
  end: number;
  /** The letters of each row. */
  rows: Box[];
}

/** From these zooms a name shows its second row (for a system that needs a look, for all) and its third. */
export const DETAIL = { look: 0.7, second: 0.88, third: 1.5 } as const;

/** The space between a block and its name, in px. */
const SPACE = { system: 12, last: 15 } as const;
/** The rows of a name: how high they are, and how much of that is above and below the letters. */
export const ROW = { name: 17, value: 17, last: 22, above: 3.5, below: 4 } as const;
/** The middle of a name is a little higher than the middle of its block: numbers look lighter than names. */
const LIFT = 2;
/** From above: the space between a block and the name on its line, and from the name to the line and to the plate. */
export const FREE = { block: 10, line: 6, plate: 9 } as const;

/**
 * How many rows a name shows at a zoom. From above there is more room, so a system that needs a look
 * always says why, and `allRowsFrom` is the zoom from which all the others have their second row too.
 */
export function rowsAt(zoom: number, needsLook: boolean, allRowsFrom?: number): 1 | 2 | 3 {
  if (zoom > DETAIL.third) return 3;
  if (allRowsFrom !== undefined) return needsLook || zoom >= allRowsFrom - 1e-6 ? 2 : 1;
  return zoom >= (needsLook ? DETAIL.look : DETAIL.second) ? 2 : 1;
}

/**
 * The box of a name in px, with the start of its part at 0, 0. `count` is how many rows it shows;
 * while a row fades, a number between them.
 *
 * From the side, a name stands beside its block, and the line of the block goes away under it. From
 * above, that line goes to the right, exactly where the name was: the name of a second column goes up
 * and stands on its line, and the name of a first column stands in front of its plate.
 */
export function nameAt(block: Block, words: WordWidths, axes: Axes, count = 2): NameBox {
  const { flat, zoom } = axes;
  const { x: middle, y: level } = onScreen(axes, block.u, block.v, block.z + block.high / 2);
  const half = halfOf(block, axes);
  const first = block.last ? ROW.last : ROW.name;
  const high = first + ROW.value * (count - 1);
  const wide = Math.max(words.name, count > 1 ? words.value : 0, count > 2 ? words.facts : 0);
  const left = block.hangs === "left";
  let away = half + (block.last ? SPACE.last : SPACE.system);
  let up = -LIFT - high / 2;
  if (flat > 0 && !block.last) {
    away = mix(away, left ? block.rim * zoom + FREE.plate : half + FREE.block, flat);
    if (!left) up = mix(up, ROW.below - high - block.under * zoom - FREE.line, flat);
  }
  const end = left ? middle - away : middle + away;
  const y = level + up;
  const row = (width: number, top: number, tall: number): Box => ({
    x: left ? end - width : end,
    y: y + top + ROW.above,
    w: width,
    h: tall - ROW.above - ROW.below,
  });
  const rows = [row(words.name, 0, first)];
  if (count >= 2) rows.push(row(words.value, first, ROW.value));
  if (count >= 3) rows.push(row(words.facts, first + ROW.value, ROW.value));
  return { x: left ? end - wide : end, y, w: wide, h: high, end, rows };
}

/** Half of the width of a block on the screen: with its round corners, less than its diagonal. */
export function halfOf({ side }: Pick<Block, "side">, { ux, vx }: Axes): number {
  const corner = side * BLOCK.corner;
  return (side / 2 - corner) * (Math.abs(ux) + Math.abs(vx)) + corner * Math.hypot(ux, vx);
}

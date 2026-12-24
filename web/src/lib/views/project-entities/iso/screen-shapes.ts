import { type Box, nameAt } from "./names";
import type { Places, Words } from "./places";
import { type Axes, onScreen, type Point } from "./project";
import { BLOCK, PLATE, TITLE } from "./sizes";

/** All that a part draws, as polygons in px of the screen: what must not lie on another thing. */

export type Shape = Point[];

/** The forms are compared in rows of this height, in px. */
export const ROW_PX = 3;

export function shapesOf(
  { plates, blocks, lines }: Places,
  words: Words,
  axes: Axes,
  rowsOf: (id: string) => number,
): Shape[] {
  const at = (u: number, v: number, z = 0) => onScreen(axes, u, v, z);
  const shapes: Shape[] = [];
  for (const { u, v, w, d, title } of plates) {
    for (const z of [0, PLATE.high])
      shapes.push(outline(u, v, w, d, PLATE.corner).map(([a, b]) => at(a, b, z)));
    const from = u + TITLE.in;
    const to = from + title.length * TITLE.size * 0.5;
    const front = v + d + TITLE.away;
    const back = front - TITLE.size * 0.7;
    shapes.push([at(from, back), at(to, back), at(to, front + 3), at(from, front + 3)]);
  }
  for (const { u, v, z, side, high } of blocks) {
    const ground = outline(u - side / 2, v - side / 2, side, side, side * BLOCK.corner);
    for (const top of [z, z + high]) shapes.push(ground.map(([a, b]) => at(a, b, top)));
  }
  for (const { corners, width } of lines)
    corners.slice(1).forEach((b, index) => {
      const a = corners[index]!;
      const [wide, deep] = Math.abs(a.v - b.v) < 0.01 ? [0, width / 2] : [width / 2, 0];
      shapes.push([
        at(a.u - wide, a.v - deep),
        at(b.u - wide, b.v - deep),
        at(b.u + wide, b.v + deep),
        at(a.u + wide, a.v + deep),
      ]);
    });
  for (const block of blocks)
    for (const { x, y, w, h } of nameAt(block, words.get(block.id)!, axes, rowsOf(block.id)).rows)
      shapes.push([
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ]);
  return shapes;
}

export function boxOf(shapes: readonly Shape[]): Box {
  if (shapes.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let [left, top] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  let [right, bottom] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const shape of shapes)
    for (const { x, y } of shape) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** What the forms take in each row of the screen: from and to, in px. */
export function spansOf(shapes: readonly Shape[]): Map<number, [number, number][]> {
  const rows = new Map<number, [number, number][]>();
  for (const shape of shapes) {
    const spans = new Map<number, [number, number]>();
    shape.forEach((a, index) => {
      const b = shape[(index + 1) % shape.length]!;
      const [low, high] = a.y < b.y ? [a, b] : [b, a];
      for (let row = Math.floor(low.y / ROW_PX); row <= Math.floor(high.y / ROW_PX); row += 1) {
        const y = Math.min(high.y, Math.max(low.y, (row + 0.5) * ROW_PX));
        const share = high.y === low.y ? null : (y - low.y) / (high.y - low.y);
        const places = share === null ? [low.x, high.x] : [low.x + (high.x - low.x) * share];
        for (const x of places) {
          const span = spans.get(row);
          if (!span) spans.set(row, [x, x]);
          else {
            span[0] = Math.min(span[0], x);
            span[1] = Math.max(span[1], x);
          }
        }
      }
    });
    for (const [row, span] of spans) {
      const own = rows.get(row);
      if (own) own.push(span);
      else rows.set(row, [span]);
    }
  }
  return rows;
}

/** Some points of the outline of a rounded rectangle on the floor. */
function outline(u: number, v: number, w: number, d: number, r: number): [number, number][] {
  const corners = [
    [u + w - r, v + d - r, 0],
    [u + r, v + d - r, 90],
    [u + r, v + r, 180],
    [u + w - r, v + r, 270],
  ] as const;
  return corners.flatMap(([cu, cv, start]) =>
    [0, 30, 60, 90].map((turn): [number, number] => {
      const angle = ((start + turn) * Math.PI) / 180;
      return [cu + r * Math.cos(angle), cv + r * Math.sin(angle)];
    }),
  );
}

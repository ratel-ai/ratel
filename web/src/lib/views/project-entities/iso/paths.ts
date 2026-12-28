import { mix } from "./collections";
import { type Axes, onScreen, type Point } from "./project";
import type { Corner } from "./street";
import { towards } from "./way";

/**
 * The forms of the map as SVG paths. A form on the floor uses u and v, and the matrix of its group
 * lays it down. Only the side of a slab needs the axes: its outline changes when the camera turns.
 */

/** The handles of a curve that looks like a quarter of a circle. */
const ROUND = 0.5523;

/** Two decimals: 0.01 px is not visible. */
export const px = (value: number): string => String(Math.round(value * 100) / 100);

/** A rounded rectangle around 0, 0, on the floor. */
export function slabPath(w: number, d: number, r: number): string {
  const [a, b] = [w / 2, d / 2];
  const arc = (x: number, y: number) => `A${px(r)} ${px(r)} 0 0 1 ${px(x)} ${px(y)}`;
  return [
    `M${px(-a + r)} ${px(-b)}H${px(a - r)}${arc(a, -b + r)}`,
    `V${px(b - r)}${arc(a - r, b)}H${px(-a + r)}${arc(-a, b - r)}`,
    `V${px(-b + r)}${arc(-a + r, -b)}Z`,
  ].join("");
}

/** The side of a slab that the camera sees, and the x of its two ends and of its front corner. */
export function sideOf(
  axes: Axes,
  w: number,
  d: number,
  r: number,
  high: number,
): { path: string; left: number; front: number; right: number } {
  const up = high * axes.z;
  const [a, b] = [w / 2 - r, d / 2 - r];
  // The two ends are where the outline is vertical on the screen, the front is its lowest point.
  const side = Math.atan2(axes.vx, axes.ux);
  const down = Math.atan2(axes.vy, axes.uy);
  const corner = (angle: number) =>
    onScreen(
      axes,
      Math.sign(nearZero(Math.cos(angle))) * a + r * Math.cos(angle),
      Math.sign(nearZero(Math.sin(angle))) * b + r * Math.sin(angle),
    );
  const [right, left, front] = [corner(side), corner(side + Math.PI), corner(down)];
  const path = [
    `M${pair({ x: right.x, y: right.y - up })}L${pair(right)}`,
    arcOf(axes, a, -b, r, side, 0),
    arcOf(axes, a, b, r, 0, Math.PI / 2),
    arcOf(axes, -a, b, r, Math.PI / 2, side + Math.PI),
    `L${pair({ x: left.x, y: left.y - up })}Z`,
  ].join("");
  return { path, left: left.x, front: front.x, right: right.x };
}

/** A line on the floor through its corners. */
export function linePath(corners: readonly Corner[]): string {
  return corners
    .map((corner, at) => {
      const { u, v, bend } = corner;
      const [before, after] = [corners[at - 1], corners[at + 1]];
      if (!before) return `M${px(u)} ${px(v)}`;
      if (!bend || !after) return `L${px(u)} ${px(v)}`;
      // A curve and not an arc: it stays right when the corner opens and the line becomes straight.
      const [into, out] = [towards(corner, before, bend), towards(corner, after, bend)];
      const handle = (end: { u: number; v: number }) =>
        `${px(mix(end.u, u, ROUND))} ${px(mix(end.v, v, ROUND))}`;
      return `L${px(into.u)} ${px(into.v)}C${handle(into)} ${handle(out)} ${px(out.u)} ${px(out.v)}`;
    })
    .join("");
}

/** The length of that line: a round corner is shorter than its two straight sides. */
export function lineLength(corners: readonly Corner[]): number {
  return corners.reduce((total, { u, v, bend }, at) => {
    const before = corners[at - 1];
    const straight = before ? Math.hypot(u - before.u, v - before.v) : 0;
    return total + straight - (2 - Math.PI / 2) * bend;
  }, 0);
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** A part of a round corner on the floor, as one curve on the screen. It starts with a line to its start. */
function arcOf(axes: Axes, u: number, v: number, r: number, from: number, to: number): string {
  const reach = (4 / 3) * Math.tan((to - from) / 4) * r;
  const at = (angle: number, along: number) =>
    pair(
      onScreen(
        axes,
        u + r * Math.cos(angle) - along * Math.sin(angle),
        v + r * Math.sin(angle) + along * Math.cos(angle),
      ),
    );
  return `L${at(from, 0)}C${at(from, reach)} ${at(to, -reach)} ${at(to, 0)}`;
}

const pair = ({ x, y }: Point): string => `${px(x)} ${px(y)}`;

/** An angle on an axis has a cosine of almost 0: the outline has a flat side there, and its middle is fine. */
const nearZero = (value: number): number => (Math.abs(value) < 1e-9 ? 0 : value);

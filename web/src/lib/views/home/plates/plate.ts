import type { PlateFrame, Window } from "./frame";
import type { Lines } from "./lines";
import { smooth } from "./noise";
import type { PressSetting } from "./press";
import type { Spot } from "./series";

/** What can change in a picture that stands: the ring has all of it, and the others nothing. */
export type PlateState = {
  /** The place in the ring of the case that a person points at, or null. */
  pointed: number | null;
  /** How many of the moons that only the fix fills are full, in their order: 2.5 is two and a half. */
  filled: number;
};

/** One picture, for one size and one set of data. */
export type Plate = {
  setting: PressSetting;
  /** The middle of the picture: the ink runs from here to the edges. */
  focus: Spot;
  /** The lines, from back to front. */
  layers: (state: PlateState) => Lines[];
  /** How many moons only the fix fills: `filled` goes from 0 to this. */
  fills: number;
  /** What another state of a case changes: the case itself, and its light on the lines near it. */
  near: (index: number) => Region | null;
  /** The case that is number `order` of those that the fix fills. */
  fillAt: (order: number) => number | null;
};

/** A square part of a picture: its middle, and half its side. */
export type Region = Spot & { r: number };

/** A plate whose picture has one state. */
export const STILL = { fills: 0, near: () => null, fillAt: () => null };

/** A round spot of ink. */
export function dot(lines: Lines, ink: "ink" | "accent", { x, y }: Spot, r: number): void {
  lines.begin("rule", ink, { hold: 1 });
  for (let i = 0; i <= 10; i++) {
    const s = Math.cos((i / 10) * Math.PI);
    lines.add(x - s * r, y, 2 * r * Math.sqrt(1 - s * s), 1);
  }
  lines.end();
}

/** The limit of an alert. Beside words the line ends in a point. On a card it runs from edge to edge. */
export function drawLimit(
  lines: Lines,
  { x: left, w }: Window,
  y: number,
  frame: PlateFrame,
): void {
  const right = left + w;
  const open = frame.place === "side" ? 46 : 0;
  lines.begin("rule", "accent", { hold: 1 });
  for (let x = left - 4; x <= right + 4; x += 6) {
    lines.add(x, y, 1.6, open ? smooth(right - 2, right - open, x) : 1);
  }
  lines.end();
}

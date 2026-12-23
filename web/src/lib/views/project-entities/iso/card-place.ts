import { clamp, sum } from "./collections";
import type { Scene } from "./hit";
import { type Box, halfOf } from "./names";
import { onScreen, type Point } from "./project";

/** Where the card of a system stands: next to its block, where it covers the least. */

/** The distance from a card to its block and to the edge of the widget, in px. */
const AWAY = 16;
const EDGE = 12;
/** From one place that a card tries to the next one, in px. */
const STEP = 20;
/** How bad it is to cover a thing. */
const COVERS = { control: 400, self: 60, name: 20, path: 6, other: 1 } as const;
/** A line has one box of this size for each step of this length, in px. */
const DOT = { size: 12, step: 14 } as const;

export interface CardRequest {
  /** The system of the card, and the systems and lines on its path. */
  id: string;
  path: ReadonlySet<string>;
  scene: Scene;
  names: ReadonlyMap<string, Box>;
  controls: readonly Box[];
  card: { w: number; h: number };
  widget: { width: number; height: number };
  /** Where the card of a line belongs: at the pointer. */
  pointer?: Point | null;
}

/** The upper left corner of the card, in px of the widget; null when its system is not on the map. */
export function cardPlace(request: CardRequest): Point | null {
  const { id, path, scene, names, controls, card, widget, pointer } = request;
  const things = thingsOf(scene, names);
  const own = pointer
    ? { ...pointer, w: 0, h: 0 }
    : things.find((thing) => thing.id === id && !thing.name);
  if (!own) return null;
  const weighed = [
    ...things.map((thing) => ({ ...thing, weight: weightOf(thing, id, path) })),
    ...controls.map((control) => ({ ...control, weight: COVERS.control })),
  ];
  const middle = { x: own.x + own.w / 2, y: own.y + own.h / 2 };
  let best: (Point & { cost: number }) | null = null;
  for (const [dx, dy] of placesAround(card, own.w / 2)) {
    const wanted = insideWidget({ x: middle.x + dx, y: middle.y + dy }, card, widget);
    for (const place of offControls(wanted, card, controls)) {
      const inside = insideWidget(place, card, widget);
      const box = { ...inside, ...card };
      // With almost the same result, the nearer place wins.
      const far = Math.hypot(inside.x + card.w / 2 - middle.x, inside.y + card.h / 2 - middle.y);
      const cost = far + sum(weighed.map((thing) => thing.weight * sharedArea(thing, box)));
      if (!best || cost < best.cost) best = { ...inside, cost };
    }
  }
  return best && { x: best.x, y: best.y };
}

/** The place of a card in the widget, a little away from its edges. */
export function insideWidget(
  { x, y }: Point,
  card: { w: number; h: number },
  { width, height }: { width: number; height: number },
): Point {
  return {
    x: clamp(x, EDGE, Math.max(EDGE, width - EDGE - card.w)),
    y: clamp(y, EDGE, Math.max(EDGE, height - EDGE - card.h)),
  };
}

// — Helpers ——————————————————————————————————————————————————————————————————

interface Thing extends Box {
  id: string;
  name: boolean;
}

function weightOf(thing: Thing, id: string, path: ReadonlySet<string>): number {
  if (thing.id === id) return thing.name ? COVERS.name : COVERS.self;
  return path.has(thing.id) ? COVERS.path : COVERS.other;
}

/** All that stands on the map, as boxes in px of the widget. A line has many small ones. */
function thingsOf(scene: Scene, names: ReadonlyMap<string, Box>): Thing[] {
  const { axes, zoom, parts, origins } = scene;
  const things: Thing[] = [...names].map(([id, box]) => ({ ...box, id, name: true }));
  const slope = (Math.abs(axes.uy) + Math.abs(axes.vy)) / (Math.abs(axes.ux) + Math.abs(axes.vx));
  parts.forEach((part, at) => {
    const origin = origins[at]!;
    const placed = (u: number, v: number, z: number) => {
      const on = onScreen(axes, u, v, z);
      return { x: scene.x + zoom * (origin.x + on.x), y: scene.y + zoom * (origin.y + on.y) };
    };
    for (const block of part.blocks) {
      const middle = placed(block.u, block.v, block.z + block.high / 2);
      const wide = halfOf(block, axes) * zoom;
      const high = wide * slope + (block.high * axes.z * zoom) / 2;
      const box = { x: middle.x - wide, y: middle.y - high, w: 2 * wide, h: 2 * high };
      things.push({ ...box, id: block.id, name: false });
    }
    for (const { id, corners } of part.lines)
      corners.slice(1).forEach((corner, index) => {
        const before = corners[index]!;
        const [a, b] = [placed(before.u, before.v, 0), placed(corner.u, corner.v, 0)];
        const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / DOT.step);
        for (let step = 0; step < steps; step += 1) {
          const share = (step + 0.5) / steps;
          const [x, y] = [a.x + (b.x - a.x) * share, a.y + (b.y - a.y) * share];
          const box = { x: x - DOT.size / 2, y: y - DOT.size / 2, w: DOT.size, h: DOT.size };
          things.push({ ...box, id, name: false });
        }
      });
  });
  return things;
}

/** The places on the four sides of a system, from its middle to the corner of the card. */
function placesAround({ w, h }: { w: number; h: number }, half: number): [number, number][] {
  const [side, down] = [half + AWAY, half * 0.6 + AWAY];
  const steps = (from: number, to: number) =>
    Array.from({ length: Math.floor((to - from) / STEP) + 1 }, (_, at) => from + at * STEP);
  return [
    ...steps(-h, 0).flatMap((dy): [number, number][] => [
      [side, dy],
      [-side - w, dy],
    ]),
    ...steps(-w - half / 2, half / 2).flatMap((dx): [number, number][] => [
      [dx, down],
      [dx, -down - h],
    ]),
  ];
}

/** The place itself, or, where a control is in the way, the places next to that control. */
function offControls(place: Point, card: { w: number; h: number }, controls: readonly Box[]) {
  const over = controls.find((control) => sharedArea(control, { ...place, ...card }) > 0);
  if (!over) return [place];
  return [
    { ...place, y: over.y + over.h },
    { ...place, y: over.y - card.h },
    { ...place, x: over.x + over.w },
    { ...place, x: over.x - card.w },
  ];
}

/** The area that two boxes share, in px². */
function sharedArea(a: Box, b: Box): number {
  const wide = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const high = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return wide > 0 && high > 0 ? wide * high : 0;
}

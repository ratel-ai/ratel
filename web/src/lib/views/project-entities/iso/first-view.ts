import { type Box, nameAt } from "./names";
import type { Places, Words } from "./places";
import { type Axes, onScreen, type Point } from "./project";
import { boxOf, ROW_PX, type Shape, shapesOf, spansOf } from "./screen-shapes";

/**
 * The first view of the map: how large it is, and where each part stands in the widget. Each part
 * has its own shape, and a small part fits into the free corner of a large one. So the parts move
 * together until only a little space is between them: side by side, or one below the other in a
 * widget that is higher than it is wide.
 */

/** The parts at one zoom. `rowsOf` is how many rows the name of a system shows. */
export interface Layout {
  parts: Places[];
  axes: Axes;
  rowsOf: (id: string) => number;
}

export interface Widget {
  width: number;
  height: number;
  /** The boxes of the controls, with the space around them. */
  controls: readonly Box[];
  words: Words;
  /** How important a system is, for a map that does not fit. */
  weigh: (id: string) => number;
}

/** A place of part number `i` is at `x + zoom * (origins[i].x + its place on the screen)` of the widget. */
export interface View {
  flat: number;
  zoom: number;
  x: number;
  y: number;
  parts: readonly Places[];
  origins: readonly Point[];
  /** All forms and names, without the zoom. */
  box: Box;
  /** The full map is in the widget, and no control lies on it. */
  fits: boolean;
}

/** The zooms of the first view, the largest first. */
const ZOOMS = [
  1.3, 1.2, 1.1, 1, 0.98, 0.96, 0.94, 0.92, 0.9, 0.88, 0.86, 0.84, 0.82, 0.8, 0.78, 0.76, 0.74,
  0.72, 0.7, 0.68, 0.66, 0.64, 0.62,
];
/** A map that does not fit has this zoom, and the user moves it. */
const READABLE = 0.9;
/** The distance to the edges of the widget, in px. A name nearer than `SEEN` is not clear: the edge is soft. */
const EDGE = 14;
const SEEN = 22;
/** The least space between two parts, from the side and from above, in px. */
const APART = { side: 24, above: 60 } as const;
/** The map moves at most this far away from the controls, in px. */
export const AWAY = 40;

export function firstView(
  layout: (zoom: number) => Layout,
  widget: Widget,
  away: number = AWAY,
): View {
  const { width, height } = widget;
  const inWidget = ({ box }: Arranged) => box.w <= width - 2 * EDGE && box.h <= height - 2 * EDGE;
  if (inWidget(arranged(layout(ZOOMS.at(-1)!), widget)))
    for (const zoom of ZOOMS) {
      const view = arranged(layout(zoom), widget);
      const place = inWidget(view) ? clearOfControls(view, widget, away) : null;
      if (place) return viewOf(view, place, true);
    }
  const view = arranged(layout(READABLE), widget);
  return viewOf(view, busiestPlace(view, widget), false);
}

export const meets = (a: Box, b: Box): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// — Helpers ——————————————————————————————————————————————————————————————————

interface Arranged extends Layout {
  /** Where each part stands, in px. */
  places: Point[];
  shapes: Shape[];
  box: Box;
}

function arranged(layout: Layout, { width, height, words }: Widget): Arranged {
  const drawn = layout.parts.map((part) => shapesOf(part, words, layout.axes, layout.rowsOf));
  const places =
    height > width
      ? oneBelowTheOther(drawn)
      : layout.axes.flat > 0
        ? inOneRow(drawn, layout)
        : pushedTogether(drawn);
  const shapes = drawn.flatMap((part, at) => moved(part, places[at]!));
  return { ...layout, places, shapes, box: boxOf(shapes) };
}

function viewOf({ axes, parts, places, box }: Arranged, { x, y }: Point, fits: boolean): View {
  const { flat, zoom } = axes;
  return {
    flat,
    zoom,
    x,
    y,
    parts,
    origins: places.map((place) => ({ x: place.x / zoom, y: place.y / zoom })),
    box: { x: box.x / zoom, y: box.y / zoom, w: box.w / zoom, h: box.h / zoom },
    fits,
  };
}

/** From the side: each part goes as near to the parts before it as its form lets it. */
function pushedTogether(drawn: readonly Shape[][]): Point[] {
  let taken: Shape[] = [];
  return drawn.map((shapes) => {
    const place = { x: taken.length === 0 ? 0 : nearest(taken, shapes), y: 0 };
    taken = taken.concat(moved(shapes, place));
    return place;
  });
}

/** From above: the parts stand next to each other, and the middle rows of all parts are on one line. */
function inOneRow(drawn: readonly Shape[][], { parts, axes }: Layout): Point[] {
  let right = 0;
  return drawn.map((shapes, at) => {
    const { blocks } = parts[at]!;
    const seated = blocks.filter((block) => !block.last);
    const rows = (seated.length > 0 ? seated : blocks).map((block) => block.v);
    const box = boxOf(shapes);
    const middle = (Math.min(...rows) + Math.max(...rows)) / 2;
    const place = { x: right - box.x, y: -middle * axes.zoom };
    right += box.w + APART.above;
    return place;
  });
}

/** On a phone: each part goes under the parts before it, as near to them as its form lets it. */
function oneBelowTheOther(drawn: readonly Shape[][]): Point[] {
  const turned = (shapes: readonly Shape[]) =>
    shapes.map((shape) => shape.map(({ x, y }) => ({ x: y, y: x })));
  let taken: Shape[] = [];
  return drawn.map((shapes) => {
    const { x, w } = boxOf(shapes);
    const place = { x: -x - w / 2, y: 0 };
    if (taken.length > 0) place.y = nearest(turned(taken), turned(moved(shapes, place)));
    taken = taken.concat(moved(shapes, place));
    return place;
  });
}

/** How far to the right a part must go, so that all its forms are free from the parts before it. */
function nearest(taken: readonly Shape[], shapes: readonly Shape[]): number {
  const right = new Map<number, number>();
  const left = new Map<number, number>();
  for (const [row, spans] of spansOf(taken)) right.set(row, Math.max(...spans.map(([, to]) => to)));
  for (const [row, spans] of spansOf(shapes))
    left.set(row, Math.min(...spans.map(([from]) => from)));
  let shift = Number.NEGATIVE_INFINITY;
  const near = Math.ceil(APART.side / ROW_PX);
  for (const [row, from] of left)
    for (let other = row - near; other <= row + near; other += 1) {
      const to = right.get(other);
      if (to === undefined) continue;
      const up = Math.min(APART.side, Math.abs(other - row) * ROW_PX);
      shift = Math.max(shift, to - from + Math.sqrt(APART.side ** 2 - up ** 2));
    }
  return shift === Number.NEGATIVE_INFINITY ? 0 : shift;
}

/**
 * The map in the middle of the widget, moved away from the controls only as far as it must. Null
 * when no place near the middle is free.
 */
function clearOfControls({ shapes, box }: Arranged, widget: Widget, away: number): Point | null {
  const { width, height, controls } = widget;
  const middle = {
    x: Math.round((width - box.w) / 2 - box.x),
    y: Math.round((height - box.h) / 2 - box.y),
  };
  const [left, top] = [EDGE - box.x, EDGE - box.y];
  const [right, bottom] = [width - EDGE - box.x - box.w, height - EDGE - box.y - box.h];
  const rows = spansOf(shapes);
  const isFree = (x: number, y: number) =>
    x >= left &&
    y >= top &&
    x <= right &&
    y <= bottom &&
    controls.every((control) => {
      const end = Math.floor((control.y + control.h - y) / ROW_PX);
      for (let row = Math.floor((control.y - y) / ROW_PX); row <= end; row += 1)
        for (const [from, to] of rows.get(row) ?? [])
          if (from + x < control.x + control.w && to + x > control.x) return false;
      return true;
    });
  let best: Point | null = null;
  let least = Number.POSITIVE_INFINITY;
  // A long way has larger steps, so it takes no more time.
  const step = away / 20;
  for (let dy = -away; dy <= away; dy += step)
    for (let dx = -away; dx <= away; dx += step) {
      const far = dx * dx + dy * dy;
      if (far >= least || !isFree(middle.x + dx, middle.y + dy)) continue;
      best = { x: middle.x + dx, y: middle.y + dy };
      least = far;
    }
  return best;
}

/** For a map that is larger than the widget: the place where the user sees the most calls. */
function busiestPlace({ parts, places, axes, rowsOf, box }: Arranged, widget: Widget): Point {
  const { width, height, words, weigh, controls } = widget;
  const systems = parts.flatMap(({ blocks }, at) =>
    blocks.map((block) => {
      const { x, y } = onScreen(axes, block.u, block.v, block.z + block.high / 2);
      const name = nameAt(block, words.get(block.id)!, axes, rowsOf(block.id));
      const half = (block.side * axes.zoom) / 2 + 12;
      const [left, right] = [Math.min(name.x, x - half), Math.max(name.x + name.w, x + half)];
      const [top, bottom] = [Math.min(name.y, y - half), Math.max(name.y + name.h, y + half)];
      const place = places[at]!;
      const own = { x: left + place.x, y: top + place.y, w: right - left, h: bottom - top };
      const middle = { x: x + place.x, y: y + place.y };
      return { ...own, middle, weight: weigh(block.id) };
    }),
  );
  const [left, right] = reachOf(box.x, box.w, width);
  const [top, bottom] = reachOf(box.y, box.h, height);
  let best = { x: Math.round(right), y: Math.round(bottom) };
  let most = Number.NEGATIVE_INFINITY;
  for (let y = bottom; y >= top; y -= 12)
    for (let x = right; x >= left; x -= 12) {
      let seen = 0;
      for (const { weight, ...own } of systems) {
        const at = { ...own, x: own.x + x, y: own.y + y };
        if (at.x < SEEN || at.y < SEEN) continue;
        if (at.x + at.w > width - SEEN || at.y + at.h > height - SEEN) continue;
        if (!controls.some((control) => meets(control, at))) seen += weight;
      }
      if (seen > most) [best, most] = [{ x: Math.round(x), y: Math.round(y) }, seen];
    }
  if (most > 0 || systems.length === 0) return best;
  // A very small widget shows no system with all its words: the busiest one stands in the middle
  // of what the controls leave free.
  const busiest = systems.reduce((one, other) => (other.weight > one.weight ? other : one));
  const above = controls.filter(({ y, h }) => y + h / 2 < height / 2);
  const free = Math.max(0, ...above.map(({ y, h }) => y + h));
  return {
    x: Math.round(width / 2 - busiest.middle.x),
    y: Math.round((free + height) / 2 - busiest.middle.y),
  };
}

/** The places of the map along one axis: the middle when it fits there, else from its end to its start. */
function reachOf(from: number, long: number, room: number): [number, number] {
  if (long + 2 * SEEN > room) return [room - SEEN - from - long, SEEN - from];
  const middle = (room - long) / 2 - from;
  return [middle, middle];
}

const moved = (shapes: readonly Shape[], by: Point): Shape[] =>
  shapes.map((shape) => shape.map(({ x, y }) => ({ x: x + by.x, y: y + by.y })));

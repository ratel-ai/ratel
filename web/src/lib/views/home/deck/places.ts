/**
 * Where the cards of the deck lie, in the pile and in the spread, and when a throw sends one away.
 * Pure. A place in the pile is for the middle of a card, from the middle of the front card. The
 * same numbers of the pile are in `deck.css`, for the state at rest that the server draws.
 */

export type Point = { x: number; y: number };
export type Size = { w: number; h: number };
export type Place = Point & { turn: number; shade: number; size?: number };

/** A real pile is never straight. In px of the drawing, degrees and shares. */
const PILE: readonly Place[] = [
  { x: 0, y: 0, turn: 0, shade: 0 },
  { x: 7, y: 7, turn: 2.1, shade: 0.05 },
  { x: -8, y: 9, turn: -2.7, shade: 0.09 },
  { x: 9, y: 13, turn: 4.1, shade: 0.12 },
  { x: -7, y: 14, turn: -4.6, shade: 0.15 },
];

/** The page shows what a decision changed after this time, in ms: the card gets its seal and leaves first. */
export const AFTER_SEAL = 1500;

/** The front card and the ones that show under it. */
export const PILE_SHOWN = PILE.length;
/** The most cards of a spread. */
export const SPREAD_MOST = 12;

/** The width of the drawing: each distance scales with the card. */
const DRAWN = 408;

export const scaleOf = ({ w }: Size) => w / DRAWN;

/** The place at a depth of the pile; 0 is the front. */
export function placeOf(depth: number, scale: number): Place {
  const place = PILE[Math.min(depth, PILE.length - 1)] as Place;
  return { ...place, x: place.x * scale, y: place.y * scale };
}

/**
 * How a card of this order lies: in the last place at most, and hidden when it is further back than
 * the pile. In the spread and in the air each card shows. Below 0 the list let the card go: it lies
 * over the pile.
 */
export function seatOf(
  order: number,
  { spread, aloft }: { spread: boolean; aloft: boolean },
): { depth: number; under: boolean } {
  return {
    depth: Math.max(0, Math.min(order, PILE_SHOWN - 1)),
    under: !spread && !aloft && order >= PILE_SHOWN,
  };
}

/** A drag this long, or this fast, sends the card away. In px, and px per second. */
const SEND_AFTER = 150;
const FLICK = { speed: 620, least: 24 };

export function isSent(way: Point, speed: Point): boolean {
  const far = Math.hypot(way.x, way.y);
  return far > SEND_AFTER || (Math.hypot(speed.x, speed.y) > FLICK.speed && far > FLICK.least);
}

/** The way from the pile to a free part of the page, in px. */
export function wayOut(side: Point, { w, h }: Size): Point {
  const length = Math.hypot(side.x, side.y) || 1;
  const x = side.x / length;
  const y = side.y / length;
  const reach = Math.min(
    (w * 1.07) / Math.max(0.001, Math.abs(x)),
    (h * 1.05) / Math.max(0.001, Math.abs(y)),
  );
  return { x: x * reach, y: y * reach };
}

/** How much the speed of the hand turns the card that hangs from it, in degrees. */
const SWING = { share: 0.000034, most: 17 };

export function swingOf(grip: Point, speed: Point): number {
  const pull = (grip.x * speed.y - grip.y * speed.x) * SWING.share;
  return Math.max(-SWING.most, Math.min(SWING.most, pull));
}

/**
 * The spread: the cards lie on an arc, each a little smaller than in the pile. The one under the
 * pointer stands up.
 */
const FAN = {
  reach: 1750,
  size: 0.8,
  step: 0.56,
  rise: 54,
  grow: 1.13,
  room: 40,
  shade: 0.1,
  /** How far over and under the cards the pointer still takes one. */
  over: 70,
};

export type Fan = {
  count: number;
  size: number;
  step: number;
  middle: number;
  box: Point & Size;
  slot: Size;
  /** The place of a card, for its middle, in the coordinates of the box. `up` is the one that stands. */
  place: (index: number, up: number | null) => Required<Place>;
};

export function fanOf(count: number, slot: Size, box: Point & Size): Fan {
  const scale = scaleOf(slot);
  const size = Math.min(FAN.size, (box.h / slot.h) * 0.82);
  const middle = (count - 1) / 2;
  let step = slot.w * size * FAN.step;
  // The first and the last card turn and move aside, so they need more room than their width. A
  // smaller step turns them less, and a few rounds find the step that fits.
  for (let round = 0; middle > 0 && round < 6; round += 1) {
    const angle = (middle * step) / FAN.reach;
    const half = (slot.w * Math.cos(angle) + slot.h * Math.sin(angle)) * size * 0.5;
    step = Math.min(step, (box.w / 2 - half - FAN.room * scale) / middle);
  }
  return {
    count,
    size,
    step,
    middle,
    box,
    slot,
    place(index, up) {
      const angle = ((index - middle) * step) / FAN.reach;
      const near = up === null ? 0 : index - up;
      const aside = near === 0 ? 0 : (Math.sign(near) * FAN.room * scale) / Math.abs(near);
      const stands = up === index;
      return {
        x: box.x + box.w / 2 + Math.sin(angle) * FAN.reach + aside,
        y: box.y + box.h / 2 + (1 - Math.cos(angle)) * FAN.reach - (stands ? FAN.rise * scale : 0),
        turn: ((angle * 180) / Math.PI) * (stands ? 0.15 : 1),
        size: size * (stands ? FAN.grow : 1),
        shade: stands || up === null ? 0 : FAN.shade,
      };
    },
  };
}

/** The card of the spread that a pointer takes: its place counts, not its edge. */
export function nearestOf(fan: Fan, at: Point, up: number | null): number | null {
  const x = at.x - (fan.box.x + fan.box.w / 2);
  const y = at.y - (fan.box.y + fan.box.h / 2);
  const tall = (fan.slot.h * fan.size) / 2 + FAN.over;
  const wide = (fan.middle + 0.5) * fan.step + fan.slot.w * fan.size * 0.3;
  if (Math.abs(x) > wide || Math.abs(y) > tall) return null;
  const place = x / fan.step + fan.middle;
  // A small resistance at the border of two cards stops them from taking turns.
  const next = up !== null && Math.abs(place - up) < 0.62 ? up : Math.round(place);
  return Math.max(0, Math.min(fan.count - 1, next));
}

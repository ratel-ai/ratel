import { withoutKinks } from "./arrivals";
import { clamp, grouped } from "./collections";
import { LINE, PITCH, ROOM, STREET } from "./sizes";

/**
 * The street: the space between the plates and the last systems. A line comes from its plate along
 * u, turns into the street, goes along v, and turns to its last system, or back to another plate.
 * The lines of a bundle turn around the same centre, so their distance never changes.
 */

/** A corner of a line, with its radius. */
export interface Corner {
  u: number;
  v: number;
  bend: number;
}

/** A line that turns on its way: into the street, or between two columns of a plate. */
export interface Turning {
  id: string;
  /** Where it comes from, and where it goes to, along v. */
  v: number;
  arrive: number;
  width: number;
  /** The block that it comes from. */
  bundle: string;
  /** The system after the turn; null when it comes back to the side that it left. */
  to: string | null;
  /** The u of its way along v. */
  track: number;
  leaves: number;
  enters: number;
}

export interface LastPlace {
  id: string;
  half: number;
  high: number;
}

export function turning(
  line: Pick<Turning, "id" | "v" | "arrive" | "width" | "bundle" | "to">,
): Turning {
  return { ...line, track: 0, leaves: 0, enters: 0 };
}

/** The place of each last system, and the corners of each line after its plate. */
export function streetOf(
  wires: readonly Turning[],
  lasts: readonly LastPlace[],
  start: number,
): { lasts: Map<string, { u: number; v: number }>; ways: Map<string, Corner[]> } {
  const targets = lasts.map((last) => ({
    ...last,
    v: 0,
    wires: wires.filter(({ to }) => to === last.id).sort((a, b) => a.v - b.v),
  }));
  placeTargets(targets);
  const bent = wires.filter((wire) => wire.arrive !== wire.v);
  const end = giveTracks(bent, start + STREET.away);
  // The bends to a last system have one centre: the furthest track has the smallest radius.
  for (const own of grouped(
    bent.filter(({ to }) => to !== null),
    ({ to }) => to,
  ).values()) {
    const furthest = Math.max(...own.map(({ track, width }) => track + width / 2));
    for (const wire of own)
      wire.enters = Math.min(STREET.bend + furthest - wire.track, STREET.most);
  }
  // All last systems stand on one line, behind the widest bend and a straight piece that shows.
  const reach = end + STREET.bend + STREET.straight;
  const places = new Map(
    targets.map(({ id, half, high, v }) => [id, { u: reach + high / (2 * SLOPE) + half, v }]),
  );
  const ways = new Map<string, Corner[]>();
  for (const wire of wires) {
    const place = wire.to === null ? undefined : places.get(wire.to);
    const goal = place ? [{ u: place.u, v: wire.arrive, bend: 0 }] : [];
    ways.set(wire.id, wire.arrive === wire.v ? goal : [...cornersOf(wire), ...goal]);
  }
  return { lasts: places, ways };
}

/**
 * Gives each line its track, in the order with the fewest crossings. Returns the end of the last one.
 */
export function giveTracks(wires: readonly Turning[], start: number): number {
  const order = [...wires].sort((a, b) => Math.abs(a.arrive - a.v) - Math.abs(b.arrive - b.v));
  for (let better = true, round = 0; better && round < 60; round += 1) {
    better = false;
    for (let at = 0; at < order.length - 1; at += 1) {
      const [a, b] = [order[at]!, order[at + 1]!];
      if (crossings(b, a) >= crossings(a, b)) continue;
      [order[at], order[at + 1]] = [b, a];
      better = true;
    }
  }
  let end = start;
  order.forEach((wire, at) => {
    let edge = start;
    for (const other of order.slice(0, at))
      if (sideBySide(wire, other)) edge = Math.max(edge, other.track + other.width / 2 + LINE.gap);
    wire.track = edge + wire.width / 2;
    end = Math.max(end, edge + wire.width);
  });
  // The lines of one block that turn to the same side have one centre.
  for (const own of grouped(wires, (wire) => `${wire.bundle} ${wire.arrive > wire.v}`).values()) {
    const first = Math.min(...own.map(({ track, width }) => track - width / 2));
    for (const wire of own) {
      wire.leaves = Math.min(STREET.bend + wire.track - first, STREET.most);
      wire.enters = STREET.bend + wire.width / 2;
    }
  }
  return end;
}

/** The two corners of a line on its track. Two bends on a short way share it. */
export function cornersOf({ track, v, arrive, leaves, enters }: Turning): Corner[] {
  const long = Math.abs(arrive - v);
  return [
    { u: track, v, bend: sharedBend(leaves, enters, long) },
    { u: track, v: arrive, bend: sharedBend(enters, leaves, long) },
  ];
}

/** The radius of a bend when it shares a straight way with another one. No radius becomes too small. */
export function sharedBend(own: number, other: number, long: number): number {
  if (own + other <= long) return own;
  const least = Math.min(STREET.least, long / 2);
  return clamp((own * long) / (own + other), Math.min(own, least), long - Math.min(other, least));
}

/** The distance between two lines side by side: less than usual when they have too little room. */
export function gapBetween(widths: readonly number[], room: number): number {
  if (widths.length < 2) return LINE.gap;
  const lines = widths.reduce((total, width) => total + width, 0);
  return Math.min(LINE.gap, Math.max(0, (room - lines) / (widths.length - 1)));
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** A block hides the floor behind it: its height divided by two times this. */
const SLOPE = 0.4472;

interface Target extends LastPlace {
  v: number;
  wires: Turning[];
}

/**
 * A last system stands where one of its middle lines comes from, so that this line is straight.
 * When some of them want almost the same place, they stand side by side around it.
 */
function placeTargets(targets: readonly Target[]): void {
  const offsets = new Map<Turning, number>();
  const groups: { wants: number[]; members: Target[] }[] = [];
  const called = targets.filter((target) => target.wires.length > 0);
  called.forEach((target, at) => {
    const { wires } = target;
    const widths = wires.map((wire) => wire.width);
    const gap = gapBetween(widths, ROOM.last);
    let offset = -(widths.reduce((total, width) => total + width + gap, -gap) / 2);
    for (const wire of wires) {
      offsets.set(wire, offset + wire.width / 2);
      offset += wire.width + gap;
    }
    const middle = wires[Math.floor(wires.length / 2)]!;
    // Without its own distance from the first one, each group of neighbours has one common place.
    let group = {
      wants: [middle.v - offsets.get(middle)! - at * PITCH.last],
      members: [target],
    };
    for (let before = groups.at(-1); before; before = groups.at(-1)) {
      if (placeOf(before) < placeOf(group)) break;
      groups.pop();
      group = {
        wants: [...before.wants, ...group.wants],
        members: [...before.members, ...group.members],
      };
    }
    groups.push(group);
  });
  let next = 0;
  let at = 0;
  for (const group of groups)
    for (const target of group.members) {
      target.v = placeOf(group) + at * PITCH.last;
      for (const wire of target.wires) wire.arrive = target.v + offsets.get(wire)!;
      at += 1;
    }
  const goals = called.map(({ v, half, wires }) => ({
    v,
    half,
    arrivals: wires.map((wire) => ({ ...wire, straight: false })),
  }));
  withoutKinks(goals, PITCH.last);
  called.forEach((target, index) => {
    const goal = goals[index]!;
    target.v = goal.v;
    target.wires.forEach((wire, own) => {
      wire.arrive = goal.arrivals[own]!.arrive;
    });
    next = goal.v + PITCH.last;
  });
  // The ones that nothing calls stand after them.
  for (const target of targets) {
    if (target.wires.length > 0) continue;
    target.v = next;
    next += PITCH.last;
  }
}

/** The middle one of the places that the members of a group want. */
function placeOf({ wants }: { wants: readonly number[] }): number {
  return [...wants].sort((a, b) => a - b)[Math.floor(wants.length / 2)]!;
}

/** How often two lines cross when `inner` is nearer to the plates than `outer`. */
function crossings(inner: Turning, outer: Turning): number {
  const passes = (v: number, wire: Turning) =>
    v > Math.min(wire.v, wire.arrive) && v < Math.max(wire.v, wire.arrive);
  // The outer line goes over the inner track as it leaves the plates, and as it comes back to them.
  const over =
    Number(passes(outer.v, inner)) + Number(outer.to === null && passes(outer.arrive, inner));
  // The inner line goes over the outer track on the way to its last system.
  return over + Number(inner.to !== null && passes(inner.arrive, outer));
}

/** Two lines are next to each other for some way. */
function sideBySide(a: Turning, b: Turning): boolean {
  const from = Math.max(Math.min(a.v, a.arrive), Math.min(b.v, b.arrive));
  const to = Math.min(Math.max(a.v, a.arrive), Math.max(b.v, b.arrive));
  return from < to + STREET.bend * 2;
}

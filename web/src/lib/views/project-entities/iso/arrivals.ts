import { LINE, STREET } from "./sizes";

/**
 * Where the lines arrive at the last systems. A line turns two times on its way there, and a way
 * that is too short makes a kink of the two bends. Such a line stays straight and arrives a little
 * off the middle, or its last system moves by some steps.
 */

export interface Arrival {
  /** Where the line comes from, along v. */
  v: number;
  arrive: number;
  width: number;
  /** It has no corner in the street, so it cannot turn there. */
  straight: boolean;
}

export interface Goal {
  v: number;
  half: number;
  /** In the order of their `v`. */
  arrivals: Arrival[];
}

/** The shortest way between two lines that has room for the two smallest bends. */
const TURN = 2 * STREET.least;
/** A last system moves at most this far. */
const FAR = 60;
/** A straight line that arrives this far from the middle still looks right. */
const NEAR = 16;
const SAME = 0.01;

/** Changes the places of the goals and of the arrivals where a line has a kink. `goals` are in the order of their v. */
export function withoutKinks(goals: readonly Goal[], apart: number): void {
  const now = goals.map((goal) => arrivedAt(goal, goal.v));
  if (goals.every(({ arrivals }, at) => isSmooth(arrivals, now[at]!))) {
    for (const [at, goal] of goals.entries()) settle(goal, goal.v, now[at]!);
    return;
  }
  if (moveTogether(goals)) return;
  // One after the other, from the back to the front or the other way round.
  const [toFront, toBack] = [oneByOne(goals, apart), mirrored(oneByOne(mirrored(goals), apart))];
  const kinks = (tried: readonly Goal[]) =>
    tried.filter(
      (goal) =>
        !isSmooth(
          goal.arrivals,
          goal.arrivals.map(({ arrive }) => arrive),
        ),
    ).length;
  const better = kinks(toBack) < kinks(toFront) ? toBack : toFront;
  for (const [at, goal] of goals.entries())
    settle(
      goal,
      better[at]!.v,
      better[at]!.arrivals.map(({ arrive }) => arrive),
    );
}

// — Helpers ——————————————————————————————————————————————————————————————————

/**
 * Moves all goals by the same distance, so that no line has a kink. As many lines as possible are
 * straight and arrive near the middle, and then as near as they can. False when there is no such
 * distance.
 */
function moveTogether(goals: readonly Goal[]): boolean {
  let best: { by: number; near: number; off: number; places: number[][] } | null = null;
  for (let step = 0; step <= 2 * TURN; step += 1) {
    const by = stepOf(step);
    const places = goals.map((goal) => placesAt(goal, goal.v + by));
    if (!places.every((own) => own !== null)) continue;
    const offs = goals.flatMap(({ v, arrivals }, at) =>
      arrivals.flatMap((arrival, own) =>
        places[at]![own] === arrival.v ? [Math.abs(arrival.v - v - by)] : [],
      ),
    );
    const near = offs.filter((off) => off <= NEAR).length;
    const off = Math.max(0, ...offs);
    if (!best || near > best.near || (near === best.near && off < best.off - SAME))
      best = { by, near, off, places };
  }
  if (!best) return false;
  for (const [at, goal] of goals.entries()) settle(goal, goal.v + best.by, best.places[at]!);
  return true;
}

/** New goals: each one goes to the nearest place that has no kink and keeps its distance. */
function oneByOne(goals: readonly Goal[], apart: number): Goal[] {
  let least = Number.NEGATIVE_INFINITY;
  return goals.map((goal) => {
    const start = Math.max(goal.v, least);
    // Without a better place, a line that cannot turn still ends under its system.
    const held = overStraight(goal, start);
    let place = { v: held, arrives: arrivedAt(goal, held) };
    for (let step = 0; step <= 2 * FAR; step += 1) {
      const v = start + stepOf(step);
      const arrives = v < least ? null : placesAt(goal, v);
      if (!arrives) continue;
      place = { v, arrives };
      break;
    }
    least = place.v + apart;
    const arrivals = goal.arrivals.map((one, at) => ({ ...one, arrive: place.arrives[at]! }));
    return { ...goal, v: place.v, arrivals };
  });
}

/** The place nearest to `v` where the lines that cannot turn end under the system. */
function overStraight({ half, arrivals }: Goal, v: number): number {
  const fixed = arrivals.filter(({ straight }) => straight);
  if (fixed.length === 0) return v;
  const low = Math.max(...fixed.map((one) => one.v + one.width / 2 - half));
  const high = Math.min(...fixed.map((one) => one.v - one.width / 2 + half));
  return low > high ? (low + high) / 2 : Math.min(high, Math.max(low, v));
}

/** The same goals, seen from the other side of the street. */
const mirrored = (goals: readonly Goal[]): Goal[] =>
  goals.toReversed().map((goal) => ({
    ...goal,
    v: -goal.v,
    arrivals: goal.arrivals.toReversed().map((one) => ({ ...one, v: -one.v, arrive: -one.arrive })),
  }));

function settle(goal: Goal, v: number, places: readonly number[]): void {
  goal.v = v;
  goal.arrivals.forEach((arrival, at) => {
    arrival.arrive = places[at]!;
  });
}

/** Some steps to the back, the same to the front, then further: 0, -1, 1, -2, 2. */
const stepOf = (step: number): number => (step % 2 ? -1 : 1) * Math.ceil(step / 2);

const isSmooth = (arrivals: readonly Arrival[], places: readonly number[]): boolean =>
  arrivals.every(({ v, straight }, at) => {
    const far = Math.abs(places[at]! - v);
    return far < SAME || (far >= TURN && !straight);
  });

/** Where the lines arrive when they go with their system to `v`. */
const arrivedAt = ({ v: was, half, arrivals }: Goal, v: number): number[] =>
  arrivals.map(({ arrive, v: from, straight }) => {
    if (straight && Math.abs(from - v) <= half) return from;
    const place = arrive + v - was;
    return Math.abs(place - from) < SAME ? from : place;
  });

/** Where each line arrives when the system stands at `v`; null when one of them has a kink there. */
function placesAt(goal: Goal, v: number): number[] | null {
  const { half, arrivals } = goal;
  const asBefore = arrivedAt(goal, v);
  if (isSmooth(arrivals, asBefore)) return asBefore;

  // The lines that come from behind the block go straight on, and the near stand next to them.
  const isUnder = (place: number, width: number) => Math.abs(place - v) + width / 2 <= half;
  const under = arrivals.map((arrival) => isUnder(arrival.v, arrival.width));
  const [first, last] = [under.indexOf(true), under.lastIndexOf(true)];
  if (first < 0) return null;
  const places = arrivals.map((arrival) => arrival.v);
  const next = (at: number, beside: number) =>
    (arrivals[at]!.width + arrivals[beside]!.width) / 2 + LINE.gap;
  for (let at = first - 1; at >= 0; at -= 1) places[at] = places[at + 1]! - next(at, at + 1);
  for (let at = last + 1; at < places.length; at += 1)
    places[at] = places[at - 1]! + next(at, at - 1);
  const fits = places.every((place, at) => {
    const before = places[at - 1];
    return (
      isUnder(place, arrivals[at]!.width) &&
      (before === undefined || place - before >= next(at, at - 1) - LINE.gap - SAME)
    );
  });
  return fits && isSmooth(arrivals, places) ? places : null;
}

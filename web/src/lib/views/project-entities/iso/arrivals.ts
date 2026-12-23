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
const SAME = 0.01;

/** Changes the places of the goals and of the arrivals where a line has a kink. `goals` are in the order of their v. */
export function withoutKinks(goals: readonly Goal[], apart: number): void {
  let least = Number.NEGATIVE_INFINITY;
  for (const goal of goals) {
    const start = Math.max(goal.v, least);
    for (let step = 0; step <= 2 * FAR; step += 1) {
      // Some steps to the back, the same to the front, then further.
      const v = start + (step % 2 ? -1 : 1) * Math.ceil(step / 2);
      const places = v < least ? null : placesAt(goal, v);
      if (!places) continue;
      goal.v = v;
      goal.arrivals.forEach((arrival, at) => {
        arrival.arrive = places[at]!;
      });
      break;
    }
    // No place is without a kink: it only keeps its distance.
    if (goal.v < least) {
      for (const arrival of goal.arrivals) arrival.arrive += least - goal.v;
      goal.v = least;
    }
    least = goal.v + apart;
  }
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** Where each line arrives when the system stands at `v`; null when one of them has a kink there. */
function placesAt({ v: was, half, arrivals }: Goal, v: number): number[] | null {
  const smooth = (places: readonly number[]) =>
    arrivals.every((arrival, at) => {
      const far = Math.abs(places[at]! - arrival.v);
      return far < SAME || (far >= TURN && !arrival.straight);
    });
  const asBefore = arrivals.map(({ arrive, v: from }) => {
    const place = arrive + v - was;
    return Math.abs(place - from) < SAME ? from : place;
  });
  if (smooth(asBefore)) return asBefore;

  // The lines that come from behind the block go straight on, and the others stand next to them.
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
  return fits && smooth(places) ? places : null;
}

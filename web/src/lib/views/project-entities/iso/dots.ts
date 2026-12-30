import { mix, sum } from "./collections";

/** Which lines have the small points that move, and where each one starts. */

export interface Dot {
  line: string;
  /** Its place on its line, from 0 to 1. */
  share: number;
}

/** The most points on the map. */
export const MAX_DOTS = 40;
/** The way between two points: of the quietest line and of the busiest one. */
const APART = { quiet: 150, busy: 74 } as const;

/** A busy line has more points than a quiet one. On a large map only the busiest lines have one. */
export function dotsOf(lines: readonly { id: string; count: number; long: number }[]): Dot[] {
  const busiest = [...lines]
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .slice(0, MAX_DOTS);
  const most = Math.max(1, ...busiest.map((line) => line.count));
  const wanted = busiest.map(
    ({ long, count }) => long / mix(APART.quiet, APART.busy, Math.sqrt(count / most)),
  );
  // Each line has one, and the longer and busier ones share the rest.
  const room = MAX_DOTS - busiest.length;
  const more = wanted.map((count) => Math.max(0, count - 1));
  const fit = Math.min(1, room / Math.max(1, sum(more)));
  return busiest.flatMap(({ id }, index) => {
    const count = 1 + Math.floor(more[index]! * fit);
    // Not in even steps: a row of equal distances looks like a machine.
    return Array.from({ length: count }, (_, at) => ({
      line: id,
      share: ((at + chance(index) + 0.45 * chance(at, index + 1)) / count) % 1,
    }));
  });
}

/** One number from 0 to 1 for a whole number, always the same. */
function chance(index: number, salt = 0): number {
  let mixed = Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b);
  mixed = Math.imul(mixed ^ (mixed >>> 15), 0x2c1b3c6d);
  mixed = Math.imul(mixed ^ (mixed >>> 12), 0x297a2d39);
  return ((mixed ^ (mixed >>> 15)) >>> 0) / 4294967296;
}

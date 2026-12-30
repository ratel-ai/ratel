/** Whether a test can tell two arms apart. Pure. */

/** The score of one arm against another: `close` is not a tie, it is "this test cannot tell". */
export type Separation = "better" | "worse" | "close";

/**
 * Below this, a difference is more than chance. A test looks at its result up to three times (`LOOKS`
 * in `plan.ts`), and each look is one more chance to be wrong. With 2.21% at each of three looks, the
 * whole test keeps the usual 5% (the limit of Pocock). `looks.test.ts` counts it.
 */
const CHANCE = 0.0221;

/**
 * Whether two arms on the same cases can be told apart. Only the cases with another result count:
 * the exact sign test over them. It says `close` for a few changed cases, where an interval drawn
 * again from the same few cases would look sure.
 */
export function separation(better: number, worse: number): Separation {
  const changed = better + worse;
  if (changed === 0 || better === worse) return "close";
  let ways = 1;
  let tail = 0;
  for (let count = 0; count <= Math.min(better, worse); count += 1) {
    tail += ways / 2 ** changed;
    ways = (ways * (changed - count)) / (count + 1);
  }
  if (2 * tail >= CHANCE) return "close";
  return better > worse ? "better" : "worse";
}

/** The fewest improved cases that prove a gain when this many regressed. */
export function neededToProve(worse: number): number {
  let better = worse + 1;
  while (separation(better, worse) !== "better") better += 1;
  return better;
}

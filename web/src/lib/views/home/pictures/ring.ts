/** The marks of the ring of a test: one for each case, or an equal share of them for a large test. */

/** `fixed`: only the fix makes it pass. */
export type RingCase = "pass" | "fixed" | "fail";

/** Over this many cases a disc is too small to see. */
export const DISCS = 40;
/** Over this many ticks one touches the next. */
export const TICKS = 120;

/** At most `most` marks, in the shares of the cases: a state that some case has keeps a mark. */
export function fewer(cases: readonly RingCase[], most: number): readonly RingCase[] {
  if (cases.length <= most) return cases;
  const states = [...new Set(cases)];
  const sizes = states.map((state) => {
    const of = cases.filter((item) => item === state).length;
    return Math.max(1, Math.round((of / cases.length) * most));
  });
  // What the rounding gives too many or too few, the largest state takes.
  const largest = sizes.indexOf(Math.max(...sizes));
  sizes[largest] = (sizes[largest] ?? 0) + most - sizes.reduce((sum, size) => sum + size, 0);
  return states.flatMap((state, index) => Array.from({ length: sizes[index] ?? 0 }, () => state));
}

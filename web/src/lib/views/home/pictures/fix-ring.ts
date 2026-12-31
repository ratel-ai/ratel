import type { NeedsYouCard } from "../needs-you";
import { type RingCase, TICKS } from "./ring";

/** The ring of a test, from its counts. Apart from the other pictures: an MCP App view has only it. */

export type FixRing = { kind: "ring"; cases: RingCase[]; passed: number; fixed: number };

/** Null for a fix with no test. A simulation does not say which cases the fix helps. */
export function fixRing({ eval: test }: NonNullable<NeedsYouCard["fix"]>): FixRing | null {
  return test && ringOf({ passed: test.after, total: test.total, fixed: test.fixed ?? 0 });
}

/**
 * The cases in the order fixed, pass, fail: how many there are of each is what the ring says. A
 * `fail` is a case that does not pass: also one that gave no valid result, when `total` counts it.
 */
export function ringOf({
  passed,
  total,
  fixed = 0,
}: {
  passed: number;
  total: number;
  fixed?: number;
}): FixRing | null {
  if (total <= 0) return null;
  const helped = Math.min(fixed, passed);
  const cases = Array.from(
    { length: total },
    (_, index): RingCase => (index < helped ? "fixed" : index < passed ? "pass" : "fail"),
  );
  return { kind: "ring", cases, passed, fixed: helped };
}

type Test = NonNullable<NonNullable<NeedsYouCard["fix"]>["eval"]>;

/**
 * The place in the ring of a case that the card names, from its place in `cells`. The two orders are not
 * the same: the cells start with the cases that regressed, which do not pass, and they are only the
 * first ones. Null for a case that is not in the cells, or when a mark stands for more than one case.
 */
export function moonOfCase(
  { cells, after, total, fixed }: Pick<Test, "cells" | "after" | "total" | "fixed">,
  index: number,
): number | null {
  const cell = cells[index];
  const ring = ringOf({ passed: after, total, fixed: fixed ?? 0 });
  if (!cell || !ring || total > TICKS) return null;
  const moonOf = (state: Test["cells"][number]["state"]): RingCase =>
    state === "fixed" || state === "pass" ? state : "fail";
  const moon = moonOf(cell.state);
  const order = cells.slice(0, index).filter(({ state }) => moonOf(state) === moon).length;
  const place = ring.cases.indexOf(moon) + order;
  return ring.cases[place] === moon ? place : null;
}

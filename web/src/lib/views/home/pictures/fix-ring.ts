import type { NeedsYouCard } from "../needs-you";
import type { RingCase } from "./ring";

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

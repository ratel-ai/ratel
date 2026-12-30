import { bootstrapInterval } from "@/lib/synthesis/match-quality/replay";
import type { CaseResult } from "./types";

/**
 * The SHAP value of each part of the agent: its fair share of the gain of all parts together, the exact
 * Shapley value over the pass rates of each combination of the parts. Pure. Two parts need four
 * versions, and n parts need 2^n.
 */

/** The agent with the new version of these parts, and the old version of each other part. */
export type MeasuredVersion<P extends string> = {
  parts: readonly P[];
  results: readonly CaseResult[];
};

/** A change of the pass rate, with its 95% interval. */
export type Change = { change: number; low: number; high: number };

export type Shares<P extends string> = {
  /** The cases with a valid result in each version. Only these count. */
  cases: number;
  /** The pass rate with no new part, and with all of them. */
  before: number;
  after: number;
  gain: Change;
  /** The shares add up to the gain. */
  shares: Array<{ part: P } & Change>;
  /** What each part adds when all the other new parts are there. */
  onTop: Array<{ part: P; better: number; worse: number } & Change>;
};

/**
 * A part can help less, or more, beside another one. So its share is the mean of what it adds over
 * each order in which the parts can come. Each interval is a paired bootstrap over the cases: `seed`
 * makes it the same each time. Null: a version is missing, or no case is valid in all of them.
 */
export function shapleyOf<P extends string>(
  parts: readonly P[],
  versions: ReadonlyArray<MeasuredVersion<P>>,
  seed: string,
): Shares<P> | null {
  const maskOf = (some: readonly P[]) =>
    parts.reduce((mask, part, index) => (some.includes(part) ? mask | (1 << index) : mask), 0);
  const passes = new Map(versions.map((one) => [maskOf(one.parts), passesOf(one.results)]));
  const all = 2 ** parts.length - 1;
  const byMask: Array<Map<string, number>> = [];
  for (let mask = 0; mask <= all; mask += 1) {
    const found = passes.get(mask);
    if (!found) return null;
    byMask.push(found);
  }
  // One order of the cases, so the same results give the same interval.
  const ids = [...(byMask[0]?.keys() ?? [])]
    .toSorted()
    .filter((id) => byMask.every((results) => results.has(id)));
  if (ids.length === 0) return null;
  const value = (mask: number, id: string) => byMask[mask]?.get(id) ?? 0;
  const orders = factorial(parts.length);
  const changeOf = (name: string, units: readonly number[], per: number): Change => ({
    // Whole numbers until the last step, so that the shares add up.
    change: sum(units) / (per * units.length),
    ...bootstrapInterval(
      units.map((unit) => unit / per),
      `${seed}:${name}`,
    ),
  });
  const shares = parts.map((part, index) => {
    const own = 1 << index;
    const units = ids.map((id) => {
      let total = 0;
      for (let mask = 0; mask <= all; mask += 1) {
        if (mask & own) continue;
        const size = bits(mask);
        const ways = factorial(size) * factorial(parts.length - size - 1);
        total += ways * (value(mask | own, id) - value(mask, id));
      }
      return total;
    });
    return { part, ...changeOf(part, units, orders) };
  });
  const onTop = parts.map((part, index) => {
    const units = ids.map((id) => value(all, id) - value(all & ~(1 << index), id));
    return {
      part,
      better: units.filter((unit) => unit > 0).length,
      worse: units.filter((unit) => unit < 0).length,
      ...changeOf(`${part}:on-top`, units, 1),
    };
  });
  const rate = (mask: number) => sum(ids.map((id) => value(mask, id))) / ids.length;
  const gains = ids.map((id) => value(all, id) - value(0, id));
  return {
    cases: ids.length,
    before: rate(0),
    after: rate(all),
    gain: changeOf("gain", gains, 1),
    shares,
    onTop,
  };
}

/** Whether the test can tell the change from none. */
export function isProven({ low, high }: Pick<Change, "low" | "high">): boolean {
  return low > 0 || high < 0;
}

/**
 * The shares in whole points that add up to the difference of the two rates as a page shows them. The
 * part that lost the most in the rounding gets the point that is missing.
 */
export function pointsOf(
  shares: readonly number[],
  { before, after }: { before: number; after: number },
): number[] {
  const exact = shares.map((share) => share * 100);
  const points = exact.map((one) => Math.floor(one + 1e-9));
  let left = Math.round(after * 100) - Math.round(before * 100) - sum(points);
  while (left !== 0 && points.length > 0) {
    const step = Math.sign(left);
    const lost = exact.map((one, index) => step * (one - (points[index] ?? 0)));
    const next = lost.indexOf(Math.max(...lost));
    points[next] = (points[next] ?? 0) + step;
    left -= step;
  }
  return points;
}

/** 1 for a pass and 0 for a fail, by case. An invalid case is not in it. */
function passesOf(results: readonly CaseResult[]): Map<string, number> {
  return new Map(
    results.flatMap(({ caseId, result }) =>
      result === "invalid" ? [] : [[caseId, result === "pass" ? 1 : 0] as const],
    ),
  );
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function bits(mask: number): number {
  let count = 0;
  for (let rest = mask; rest > 0; rest >>= 1) count += rest & 1;
  return count;
}

function factorial(n: number): number {
  return n < 2 ? 1 : n * factorial(n - 1);
}

import { createHash } from "node:crypto";
import type { VariantScore } from "../../types";

/** The prompts that GEPA keeps, and which one it rewrites next. Pure: the seed makes each choice. */

export type PoolPrompt = {
  text: string;
  /** Its parent's place in the pool. Null: the live prompt. */
  parent: number | null;
  /** The validation cases that it passed, of the ones that count. */
  passed: string[];
};

/** The cases with a result. Only these of the first prompt count when a second one is compared. */
export function scoredCases({ cases }: VariantScore): string[] {
  return cases.filter(({ result }) => result !== "invalid").map(({ caseId }) => caseId);
}

/** The cases of `counted` that passed. A case that could not be scored did not pass. */
export function passedCases({ cases }: VariantScore, counted: readonly string[]): string[] {
  const counts = new Set(counted);
  return cases
    .filter(({ caseId, result }) => result === "pass" && counts.has(caseId))
    .map(({ caseId }) => caseId);
}

/** The place of the prompt that passes the most validation cases: of equal ones, the oldest. */
export function bestPrompt(pool: readonly PoolPrompt[]): number {
  return pool.reduce(
    (best, { passed }, at) => (passed.length > (pool[best]?.passed.length ?? 0) ? at : best),
    0,
  );
}

/**
 * The next parent, from the Pareto front: no other prompt passes all its cases and one more. A
 * prompt that passes more cases is chosen more often.
 */
export function nextParent(pool: readonly PoolPrompt[], seed: string, iteration: number): number {
  const front = pool.flatMap(({ passed }, at) =>
    pool.some((other) => covers(other.passed, passed))
      ? []
      : [{ at, weight: Math.max(1, passed.length) }],
  );
  const total = front.reduce((sum, { weight }) => sum + weight, 0);
  let left = fraction(seed, "parent", iteration) * total;
  for (const { at, weight } of front) {
    left -= weight;
    if (left < 0) return at;
  }
  return front.at(-1)?.at ?? 0;
}

/** The training cases of an iteration. Each pass over the cases has its own order. */
export function trainBatch<T extends { id: string }>(
  train: readonly T[],
  size: number,
  seed: string,
  iteration: number,
): T[] {
  const batches = Math.max(1, Math.floor(train.length / size));
  const pass = Math.floor(iteration / batches);
  const start = (iteration % batches) * size;
  return train
    .map((one) => ({ one, order: fraction(seed, "batch", pass, one.id) }))
    .sort((a, b) => a.order - b.order)
    .slice(start, start + size)
    .map(({ one }) => one);
}

function covers(wide: readonly string[], narrow: readonly string[]): boolean {
  const all = new Set(wide);
  return wide.length > narrow.length && narrow.every((id) => all.has(id));
}

/** From 0 to 1, without 1: the same for the same parts. */
function fraction(...parts: Array<string | number>): number {
  const digest = createHash("sha256").update(JSON.stringify(parts)).digest();
  return digest.readUInt32BE(0) / 2 ** 32;
}

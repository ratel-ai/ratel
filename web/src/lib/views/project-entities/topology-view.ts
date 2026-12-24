import type { EvalCorrectness } from "./systems-facts";

/**
 * The health lines of the systems on the Overview map, and the tone of each figure. Pure, so that a
 * client bundle can import it without the reads of `topology.ts`.
 */

/**
 * What a node shows as unhealthy: a share of failures, a p95 time or an eval correctness past
 * its red line (the card's chips use the same lines).
 */
export const HEALTH_LINES = {
  /** Failure share: watch from, failing from. */
  errorRate: { watch: 0.02, failing: 0.05 },
  /** p95 in ms: watch from, failing from. */
  p95Ms: { watch: 10_000, failing: 30_000 },
  /** Eval correctness: healthy from, watch from; failing below. */
  evals: { healthy: 0.9, watch: 0.75 },
} as const;

export type HealthTone = "ok" | "watch" | "failing" | "none";

export function errorTone(rate: number): HealthTone {
  if (rate >= HEALTH_LINES.errorRate.failing) return "failing";
  return rate >= HEALTH_LINES.errorRate.watch ? "watch" : "ok";
}

export function p95Tone(ms: number | null): HealthTone {
  if (ms === null) return "none";
  if (ms >= HEALTH_LINES.p95Ms.failing) return "failing";
  return ms >= HEALTH_LINES.p95Ms.watch ? "watch" : "ok";
}

export function evalTone(evals: EvalCorrectness | null): HealthTone {
  if (evals === null) return "none";
  if (evals.correct >= HEALTH_LINES.evals.healthy) return "ok";
  return evals.correct >= HEALTH_LINES.evals.watch ? "watch" : "failing";
}

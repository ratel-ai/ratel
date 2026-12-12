/**
 * Whether a project's numbers mean something yet: a ready-made threshold (an alert at twice the
 * error rate, a scorer at twice the p95) is proposed only on a base, else the person writes their
 * own. A base is this many traces over this many days in the last week.
 */
export const BASE_MIN_TRACES = 50;
export const BASE_MIN_DAYS = 2;
export const BASE_WINDOW_MS = 7 * 86_400_000;

/** Traces in the window, and how many UTC days they fall on. */
export type BaseSample = { traces: number; days: number };

export function hasBase(sample: BaseSample | null): boolean {
  return sample !== null && sample.traces >= BASE_MIN_TRACES && sample.days >= BASE_MIN_DAYS;
}

/** Every trace (error rate, latency) and the traces with a cost (cost). */
export type ProjectBase = { traces: BaseSample; costed: BaseSample };

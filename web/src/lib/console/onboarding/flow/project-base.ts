/**
 * Whether a project's numbers mean something yet: a ready-made threshold (an alert at twice the
 * error rate) comes from them only on a base, else it is a usual line. A base is this many traces over this many days in the last week.
 */
export const BASE_MIN_TRACES = 50;
export const BASE_MIN_DAYS = 2;
export const BASE_WINDOW_MS = 7 * 86_400_000;

/** Traces in the window, and how many UTC days they fall on. */
export type BaseSample = { traces: number; days: number };

export function hasBase(sample: BaseSample | null): boolean {
  return sample !== null && sample.traces >= BASE_MIN_TRACES && sample.days >= BASE_MIN_DAYS;
}

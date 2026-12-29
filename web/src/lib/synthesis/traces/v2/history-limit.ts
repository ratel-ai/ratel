import {
  EXACT_RANGE,
  resolveTraceRange,
  type TraceListSearchParams,
} from "@/lib/synthesis/traces/view";
import type { TraceTimeWindow } from "./time-range";

/**
 * The history that an organization can open on the Traces pages (`traceHistoryDays`,
 * `lib/contracts/entitlements.ts`). Pure, so the pages, the API routes of the tabs and the time
 * picker limit a window in the same way.
 */

/** Null: no limit. */
export type HistoryDays = number | null;

const DAY_MS = 86_400_000;

/**
 * A time window that never starts before `now - days`, and whether that changed it. A window that
 * ends before the limit has nothing left: it becomes the whole history that can be opened.
 */
export function limitTimeWindow(
  { since, until }: { since: Date; until: Date },
  days: HistoryDays,
  now: Date,
): { since: Date; until: Date; limited: boolean } {
  const start = days === null ? null : new Date(now.getTime() - days * DAY_MS);
  if (!start || since.getTime() >= start.getTime()) return { since, until, limited: false };
  return { since: start, until: until.getTime() > start.getTime() ? until : now, limited: true };
}

/**
 * The query of a Traces tab with its range limited: the same query, or an exact range between the
 * two instants, so each read, cursor and link of the tab resolves the limited window.
 */
export function limitTraceParams<Params extends TraceListSearchParams>(
  params: Params,
  days: HistoryDays,
  now: Date,
): { params: Params; limited: boolean } {
  const { since, until, limited } = limitTimeWindow(resolveTraceRange(params, now), days, now);
  if (!limited) return { params, limited };
  const range = { range: EXACT_RANGE, from: since.toISOString(), to: until.toISOString() };
  return { params: { ...params, ...range }, limited };
}

/** The range of an address when it starts before the history; null when the history holds it. */
export function rangeBeforeHistory(
  search: string,
  days: number,
  now: Date,
): { since: Date; until: Date } | null {
  const range = resolveTraceRange(Object.fromEntries(new URLSearchParams(search)), now);
  return limitTimeWindow(range, days, now).limited
    ? { since: range.since, until: range.until }
    : null;
}

/** A project's latest record as ISO, or null when it is older than the history. */
export function withinHistory(
  at: Date | string | null,
  days: HistoryDays,
  now: Date,
): string | null {
  if (at === null) return null;
  const since = new Date(at);
  return limitTimeWindow({ since, until: now }, days, now).limited ? null : since.toISOString();
}

/** The limit as the plan states it: absent or infinite is no limit. */
export function historyDaysOf(limits: { traceHistoryDays?: number }): HistoryDays {
  const days = limits.traceHistoryDays;
  return days === undefined || !Number.isFinite(days) ? null : Math.max(0, days);
}

/** The picker's window with the history of the organization. */
export function withHistory(
  window: TraceTimeWindow,
  history: Omit<NonNullable<TraceTimeWindow["history"]>, "limited"> | null,
  limited: boolean,
  now: Date,
): TraceTimeWindow {
  if (!history) return window;
  const own = { ...window, history: { ...history, limited } };
  // Limited up to now is "the last N days", not two instants to the second.
  return limited && Date.parse(window.until) >= now.getTime() && Number.isInteger(history.days)
    ? { ...own, preset: "relative", fromText: `now-${history.days}d`, toText: "now" }
    : own;
}

/** The neutral line of a limited window; null when nothing was limited. */
export function historyLine(window: TraceTimeWindow): string | null {
  if (!window.history?.limited) return null;
  const only = window.preset === "relative" ? "" : " only";
  return `Showing${only} the last ${dayCount(window.history.days)}.`;
}

/** "14 days", "day". */
export function dayCount(days: number): string {
  return days === 1 ? "day" : `${days} days`;
}

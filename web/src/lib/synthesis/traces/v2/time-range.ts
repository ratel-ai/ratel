import { RANGE_PRESETS, type ResolvedRange } from "@/lib/synthesis/dashboard";
import {
  EXACT_RANGE,
  exactInstants,
  isRollingDay,
  ROLLING_DAY_RANGE,
  type TraceListSearchParams,
  type TraceRangePreset,
} from "@/lib/synthesis/traces/view";
import { formatDay, formatDayRange } from "./format";

/**
 * The one time picker of the Traces tabs (RTL-25): quick ranges and any two instants, all in
 * `range`, `from` and `to`, so every tab and every read of a tab resolves the same interval
 * (`resolveTraceRange`). An exact range is `range=exact` with ISO instants in UTC: the start is
 * in, the end is out. Pure, so the picker (a client component) and the pages share it.
 */

/** The quick ranges, in menu order: the rolling last 24 hours, then the day-based presets. */
export const TRACE_QUICK_RANGES: readonly { id: TraceRangePreset; label: string }[] = [
  { id: ROLLING_DAY_RANGE, label: "Last 24 hours" },
  ...RANGE_PRESETS,
];

/**
 * A tab's window as the picker shows it: the preset (or `custom` days, or `exact` instants), the
 * UTC days it touches, and the interval every read of the tab uses (`since` in, `until` out).
 */
export interface TraceTimeWindow {
  preset: TraceRangePreset | "custom" | typeof EXACT_RANGE;
  from: string;
  to: string;
  /** The request's UTC day, so "Today" reads the same on the server and the client. */
  today: string;
  since: string;
  until: string;
}

/** "Today" is the current UTC day, and says so: day windows are whole UTC days. */
export const TRACE_TODAY_LABEL = "Today (UTC)";

/** The old Sessions timeframe (`?window=`), before the one picker. */
const LEGACY_WINDOW_PARAM = "window";
const LEGACY_WINDOWS: Readonly<Record<string, TraceRangePreset | null>> = {
  "24h": ROLLING_DAY_RANGE,
  "7d": null,
  "30d": "30d",
};
/** What a change of window resets: the page and the open row. */
const VOLATILE = ["cursor", "peek"] as const;
const UTC_INPUT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/;

/** The query with a quick range; the instants of an exact range and the page are dropped. */
export function withQuickRange(search: string, id: TraceRangePreset): string {
  const params = parse(search);
  for (const name of ["range", "from", "to", ...VOLATILE]) params.delete(name);
  params.set("range", id);
  return query(params);
}

/** The query with an exact range between two instants, in order; the page is dropped. */
export function withExactRange(search: string, start: Date, end: Date): string {
  const [since, until] = start.getTime() <= end.getTime() ? [start, end] : [end, start];
  const params = parse(search);
  for (const name of ["range", "from", "to", ...VOLATILE]) params.delete(name);
  params.set("range", EXACT_RANGE);
  params.set("from", since.toISOString());
  params.set("to", until.toISOString());
  return query(params);
}

/**
 * An old Sessions link's `?window=` as the same range, or null when there is nothing to move.
 * A `range` already in the query wins; the old default (7 days) is the default still.
 */
export function legacyWindowSearch(search: string): string | null {
  const params = parse(search);
  const window = params.get(LEGACY_WINDOW_PARAM);
  if (window === null) return null;
  params.delete(LEGACY_WINDOW_PARAM);
  const range = Object.hasOwn(LEGACY_WINDOWS, window) ? LEGACY_WINDOWS[window] : null;
  if (!params.has("range") && range) params.set("range", range);
  return query(params);
}

/** The window a page resolved, for the picker. */
export function traceTimeWindow(
  params: TraceListSearchParams,
  range: Pick<ResolvedRange, "preset" | "from" | "to" | "since" | "until">,
  now: Date,
): TraceTimeWindow {
  return {
    preset: exactInstants(params)
      ? EXACT_RANGE
      : isRollingDay(params)
        ? ROLLING_DAY_RANGE
        : range.preset,
    from: range.from,
    to: range.to,
    today: now.toISOString().slice(0, 10),
    since: range.since.toISOString(),
    until: range.until.toISOString(),
  };
}

/** Whether the window is today's UTC day. */
export function isTraceToday(window: TraceTimeWindow): boolean {
  return window.preset === "custom" && window.from === window.today && window.to === window.today;
}

/** The window in words: its preset's name, Today, its days, or its instants in UTC. */
export function traceTimeWindowLabel(window: TraceTimeWindow): string {
  if (window.preset === EXACT_RANGE)
    return `${instantLabel(window.since)} to ${instantLabel(window.until)} UTC`;
  if (isTraceToday(window)) return TRACE_TODAY_LABEL;
  if (window.preset === "custom") return formatDayRange(window.from, window.to, window.today);
  return TRACE_QUICK_RANGES.find((range) => range.id === window.preset)?.label ?? "Last 7 days";
}

/** An instant as a `datetime-local` value in UTC, to the minute. */
export function toUtcInput(at: Date): string {
  return at.toISOString().slice(0, 16);
}

/** A `datetime-local` value read as UTC, or null when it is not a full date and time. */
export function fromUtcInput(value: string): Date | null {
  const match = UTC_INPUT.exec(value.trim());
  if (!match) return null;
  const at = new Date(`${match[1]}T${match[2]}:00.000Z`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** "Nov 3, 09:15": a day and a UTC time, seconds only where there are some. */
function instantLabel(iso: string): string {
  const time = iso.slice(11, 19).replace(/:00$/, "");
  return `${formatDay(iso.slice(0, 10))}, ${time}`;
}

function parse(search: string): URLSearchParams {
  return new URLSearchParams(search.replace(/^\?/, ""));
}

function query(params: URLSearchParams): string {
  const text = params.toString();
  return text ? `?${text}` : "";
}

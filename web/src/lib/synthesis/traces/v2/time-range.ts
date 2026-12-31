import { RANGE_PRESETS, type RangePreset, type ResolvedRange } from "@/lib/synthesis/dashboard";
import {
  formatAbsoluteInput,
  isRelativeExpression,
  parseTimeExpression,
} from "@/lib/synthesis/traces/time-expression";
import {
  EXACT_RANGE,
  exactInstants,
  isRollingDay,
  MAX_TRACE_WINDOW_DAYS,
  relativeInstants,
  type TraceListSearchParams,
} from "@/lib/synthesis/traces/view";
import { formatDay, formatDayRange } from "./format";

/**
 * The one time picker of the Traces tabs (RTL-25), as Grafana's: a From
 * and a To, each a relative expression (`now-6h`, `now/d`) or an absolute UTC time, and quick
 * ranges. The query holds it, so every tab and every read of a tab resolves the same interval
 * (`resolveTraceRange`):
 * - relative: `from=now-6h&to=now` (no `range`), read against now on each request;
 * - exact: `range=exact&from=<ISO>&to=<ISO>`, two UTC instants;
 * - day presets and days, as before: `range=7d`, `range=custom&from=<day>&to=<day>`.
 * The start is in and the end is out. Pure, so the picker (a client component) and the pages
 * share it.
 */

/** A quick range: a relative From and To, or one of the day presets. */
export type TraceQuickRange =
  | { label: string; from: string; to: string; preset?: undefined }
  | { label: string; preset: RangePreset; from?: undefined; to?: undefined };

/** The quick ranges, in menu order: relative ones as Grafana has them, then the day presets. */
export const TRACE_QUICK_RANGES: readonly TraceQuickRange[] = [
  { label: "Last 5 minutes", from: "now-5m", to: "now" },
  { label: "Last 15 minutes", from: "now-15m", to: "now" },
  { label: "Last 30 minutes", from: "now-30m", to: "now" },
  { label: "Last 1 hour", from: "now-1h", to: "now" },
  { label: "Last 3 hours", from: "now-3h", to: "now" },
  { label: "Last 6 hours", from: "now-6h", to: "now" },
  { label: "Last 12 hours", from: "now-12h", to: "now" },
  { label: "Last 24 hours", from: "now-24h", to: "now" },
  { label: "Today so far", from: "now/d", to: "now" },
  { label: "Today", from: "now/d", to: "now/d" },
  { label: "Yesterday", from: "now-1d/d", to: "now-1d/d" },
  { label: "This week so far", from: "now/w", to: "now" },
  ...RANGE_PRESETS.map(({ id, label }) => ({ label, preset: id })),
];

/** A window's kind: a day preset, whole days, two instants, or a relative From and To. */
export type TraceWindowKind = RangePreset | "custom" | typeof EXACT_RANGE | "relative";

/**
 * A tab's window as the picker shows it: its kind, the UTC days it touches, the interval every
 * read of the tab uses (`since` in, `until` out), and its From and To as the fields write them.
 */
export interface TraceTimeWindow {
  preset: TraceWindowKind;
  from: string;
  to: string;
  /** The request's UTC day, so "Today" reads the same on the server and the client. */
  today: string;
  since: string;
  until: string;
  /** The From field: a relative expression, or the start as `YYYY-MM-DD HH:mm:ss` UTC. */
  fromText: string;
  /** The To field, the same way. */
  toText: string;
  /** Set when the organization's trace history has a limit (`history-limit.ts`). */
  history?: {
    days: number;
    organization: { id: string; slug: string };
    /** The range asked for started before the history: this window is the part that can open. */
    limited: boolean;
    /** The window starts at the start of the history: a wider one shows no more. */
    atStart: boolean;
  };
}

/** "Today" is the current UTC day; the picker names the time zone beside the range. */
export const TRACE_TODAY_LABEL = "Today";

/** The old Sessions timeframe (`?window=`), before the one picker. */
const LEGACY_WINDOW_PARAM = "window";
const LEGACY_WINDOWS: Readonly<Record<string, string | null>> = {
  "24h": "24h",
  "7d": null,
  "30d": "30d",
};
/** What a change of window resets: the page and the open row. */
const VOLATILE = ["cursor", "peek"] as const;

/** The query with a quick range; another range's parameters and the page are dropped. */
export function withQuickRange(search: string, quick: TraceQuickRange): string {
  return quick.preset
    ? withPreset(search, quick.preset)
    : withRelativeRange(search, quick.from, quick.to);
}

/** The query with a relative From and To (`from=now-6h&to=now`); the page is dropped. */
export function withRelativeRange(search: string, from: string, to: string): string {
  const params = cleared(search);
  params.set("from", from);
  params.set("to", to);
  return query(params);
}

/** The query with an exact range between two instants, in order; the page is dropped. */
export function withExactRange(search: string, start: Date, end: Date): string {
  const [since, until] = start.getTime() <= end.getTime() ? [start, end] : [end, start];
  const params = cleared(search);
  params.set("range", EXACT_RANGE);
  params.set("from", since.toISOString());
  params.set("to", until.toISOString());
  return query(params);
}

/**
 * The query for a From and a To as typed, or why they cannot be applied. Two absolute times are
 * an exact range; a relative one on either side keeps the range relative (an absolute side is
 * written as its UTC instant).
 */
export function applyTimeFields(
  search: string,
  fromText: string,
  toText: string,
  now: Date,
): { search: string } | { error: string } {
  const since = parseTimeExpression(fromText, now);
  const until = parseTimeExpression(toText, now, { roundUp: true });
  if (!since) return { error: "From is not a time. Try now-6h or 2026-12-09 06:00." };
  if (!until) return { error: "To is not a time. Try now or 2026-12-10 18:00." };
  if (until.getTime() <= since.getTime()) return { error: "To must be after From." };
  if (until.getTime() - since.getTime() > MAX_TRACE_WINDOW_DAYS * 86_400_000)
    return { error: `The range is longer than ${MAX_TRACE_WINDOW_DAYS} days. Pick a shorter one.` };
  const relative = isRelativeExpression(fromText) || isRelativeExpression(toText);
  if (!relative) return { search: withExactRange(search, since, until) };
  const side = (text: string, at: Date) =>
    isRelativeExpression(text) ? text.trim() : at.toISOString();
  return { search: withRelativeRange(search, side(fromText, since), side(toText, until)) };
}

/** The quick ranges whose name or From or To holds the text, in menu order. */
export function searchQuickRanges(text: string): TraceQuickRange[] {
  const needle = text.trim().toLowerCase();
  if (!needle) return [...TRACE_QUICK_RANGES];
  return TRACE_QUICK_RANGES.filter((range) =>
    [range.label, range.from ?? "", range.to ?? ""].some((part) =>
      part.toLowerCase().includes(needle),
    ),
  );
}

/** Whether a quick range is the window's. */
export function isQuickRangeOf(quick: TraceQuickRange, window: TraceTimeWindow): boolean {
  return quick.preset
    ? window.preset === quick.preset
    : window.preset === "relative" && window.fromText === quick.from && window.toText === quick.to;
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
  // A range in the query wins, a relative From and To included.
  const ranged = params.has("range") || params.has("from") || params.has("to");
  if (!ranged && range) params.set("range", range);
  return query(params);
}

/** The window a page resolved, for the picker. */
export function traceTimeWindow(
  params: TraceListSearchParams,
  range: Pick<ResolvedRange, "preset" | "from" | "to" | "since" | "until">,
  now: Date,
): TraceTimeWindow {
  // Relative only when the server read it as such: a fallback is the default window, named so.
  const relative = isRollingDay(params)
    ? { from: "now-24h", to: "now" }
    : relativeInstants(params, now);
  return {
    preset: exactInstants(params) ? EXACT_RANGE : relative ? "relative" : range.preset,
    from: range.from,
    to: range.to,
    today: now.toISOString().slice(0, 10),
    since: range.since.toISOString(),
    until: range.until.toISOString(),
    fromText: relative?.from ?? formatAbsoluteInput(range.since),
    toText: relative?.to ?? formatAbsoluteInput(range.until),
  };
}

/** Whether the window is today's UTC day. */
export function isTraceToday(window: TraceTimeWindow): boolean {
  return window.preset === "custom" && window.from === window.today && window.to === window.today;
}

/** The window in words: its quick range's name, Today, its days, or its From and To. */
export function traceTimeWindowLabel(window: TraceTimeWindow): string {
  const quick = TRACE_QUICK_RANGES.find((range) => isQuickRangeOf(range, window));
  if (quick) return quick.label;
  if (window.preset === EXACT_RANGE)
    // The picker names the time zone beside the range.
    return `${instantLabel(window.since)} to ${instantLabel(window.until)}`;
  if (window.preset === "relative" && window.history?.limited)
    return `Last ${window.history.days === 1 ? "day" : `${window.history.days} days`}`;
  if (window.preset === "relative") return `${window.fromText} to ${window.toText}`;
  if (isTraceToday(window)) return TRACE_TODAY_LABEL;
  if (window.preset === "custom") return formatDayRange(window.from, window.to, window.today);
  return "Last 7 days";
}

function withPreset(search: string, preset: RangePreset): string {
  const params = cleared(search);
  params.set("range", preset);
  return query(params);
}

/** The query without any range and without the page. */
function cleared(search: string): URLSearchParams {
  const params = parse(search);
  for (const name of ["range", "from", "to", ...VOLATILE]) params.delete(name);
  return params;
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

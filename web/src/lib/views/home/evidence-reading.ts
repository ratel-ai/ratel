import type { Aggregation } from "@/lib/contracts/query";
import { type MetricUnit, nothingIsZero } from "@/lib/synthesis/metrics/catalog";
import type { MetricResult } from "@/lib/synthesis/metrics/query";
import { axisTicks, formatMetric, lineSegments } from "@/lib/views/dashboards/chart-model";

/**
 * What the large chart of a card says in words and figures: its last reading and the change, the
 * days on the wrong side of a limit, and the labels of its two axes. Everything comes from the
 * readings that the chart shows. Pure, client-safe. Times are UTC, as in each chart.
 */

type Readings = {
  values: readonly (number | null)[];
  buckets: readonly string[];
  bucket: MetricResult["bucket"];
};

/** The lines of the grid over zero, at most. */
const LINES = 5;

/** The steps of a time axis over a minute, in ms: 10 s to 1 day. */
const TIME_STEPS = [10, 15, 30, 60, 120, 300, 600, 900, 1_800, 3_600, 7_200, 14_400, 21_600, 43_200]
  .concat(86_400)
  .map((seconds) => seconds * 1_000);

const BUCKET_MS = { hour: 3_600_000, day: 86_400_000 } as const;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** The last reading, what it is and when, and its change from the first one; null with no reading. */
export function chartNote({
  values,
  buckets,
  bucket,
  unit,
  what,
  soFar = null,
}: Readings & {
  unit: MetricUnit;
  what: string;
  /** For a count or a total, which grows until its time is over: the time now. */
  soFar?: { now: Date } | null;
}): {
  figure: string;
  what: string;
  change: string;
} | null {
  const first = values.findIndex((value) => value !== null);
  const last = values.findLastIndex((value) => value !== null);
  const [from, to] = [values[first], values[last]];
  const [start, end] = [buckets[first], buckets[last]];
  if (typeof from !== "number" || typeof to !== "number" || !start || !end) return null;
  if (soFar && Date.parse(end) + BUCKET_MS[bucket] > soFar.now.getTime()) {
    // A part of a day is not less than a full one: the one before it stands beside it.
    const before = values.findLastIndex((value, index) => value !== null && index < last);
    return {
      figure: formatMetric(to, unit),
      what: `${what}, ${dayName(end, bucket)} so far`,
      change:
        before < 0
          ? "The only reading"
          : `${formatMetric(values[before] ?? null, unit)} on ${dayName(buckets[before] ?? "", bucket)}`,
    };
  }
  return {
    figure: formatMetric(to, unit),
    what: `${what}, ${dayName(end, bucket)}`,
    change:
      first === last
        ? "The only reading"
        : `${changeWords(to - from, unit)} on ${dayName(start, bucket)}`,
  };
}

/** A line in more pieces than this, each of fewer readings than `PIECE` on average, is no line. */
const PIECES = 5;
const PIECE = 3;

/**
 * A curve needs readings next to each other. When most of them have no neighbor, or the line is in
 * many short pieces (the hours of an agent with few runs), each one is a needle: a dot on a thin
 * line from the limit, or from zero.
 */
export function chartForm(values: readonly (number | null)[]): "curve" | "needles" {
  const runs = lineSegments(values);
  const readings = runs.reduce((sum, run) => sum + run.length, 0);
  const alone = runs.filter((run) => run.length === 1).length;
  const broken = runs.length > PIECES && readings < runs.length * PIECE;
  return alone * 2 > readings || broken ? "needles" : "curve";
}

/**
 * The readings without the ones of a time that the 7 days hold only in part: the bucket that they
 * start inside, and the one that is not over. The count of a part of an hour is low, and says
 * nothing of a limit from below for a whole one.
 */
export function wholeOnly({
  values,
  buckets,
  bucket,
  since,
  until,
}: Readings & {
  /** The time that was read: a tab can stay open for long after it. */
  since: string;
  until: string;
}): (number | null)[] {
  const [from, to] = [Date.parse(since), Date.parse(until)];
  return values.map((value, index) => {
    const start = Date.parse(buckets[index] ?? "");
    return start >= from && start + BUCKET_MS[bucket] <= to ? value : null;
  });
}

/** How many days have a reading on the wrong side of the limit, and the reading furthest that way. */
export function limitReading({
  values,
  buckets,
  bucket,
  threshold,
  below,
}: Readings & { threshold: number; below: boolean }): {
  wrongDays: number;
  extreme: { value: number; at: string } | null;
} {
  const wrong = new Set<string>();
  let extreme: { value: number; index: number } | null = null;
  for (const [index, value] of values.entries()) {
    if (value === null) continue;
    if (below ? value < threshold : value > threshold) wrong.add(dayOf(buckets[index]));
    if (!extreme || (below ? value < extreme.value : value > extreme.value)) {
      extreme = { value, index };
    }
  }
  return {
    wrongDays: wrong.size,
    extreme: extreme && {
      value: extreme.value,
      at: dayName(buckets[extreme.index] ?? "", bucket),
    },
  };
}

/**
 * The words after the count of `limitReading`. The chart of an alert covers 7 times 24 hours, which
 * touch 8 dates: with all of them, the words name the first one.
 */
export function wrongSideNote({
  wrongDays,
  below,
  buckets,
}: {
  wrongDays: number;
  below: boolean;
  buckets: readonly string[];
}): string {
  const when = wrongDays > 7 ? `since ${dayName(buckets[0] ?? "", "day")}` : "in the last 7 days";
  return `${wrongDays === 1 ? "day" : "days"} ${below ? "under" : "over"} the limit ${when}`;
}

/**
 * Whether the limit of an alert means something on the readings of a chart. A count or a total of
 * one hour is not the one of 5 minutes; a rate, a percentile and an average have the same scale.
 */
export function limitFits({
  aggregation,
  bucket,
  windowMinutes,
}: {
  aggregation: Aggregation;
  bucket: MetricResult["bucket"];
  windowMinutes: number;
}): boolean {
  return !nothingIsZero(aggregation) || BUCKET_MS[bucket] === windowMinutes * 60_000;
}

/** Whether a part of an hour or a day says nothing of the limit: a count from below grows over it. */
export function countsWhole(
  rule: Parameters<typeof limitFits>[0] & { /** The alert fires under it. */ below: boolean },
): boolean {
  return rule.below && nothingIsZero(rule.aggregation) && limitFits(rule);
}

/** A formatted value as its numbers and their units: "3.8 s", "1 min 20 s", "$3.20". */
export function figureParts(text: string): { value: string; unit: string | null }[] {
  return text.split(" ").map((part) => {
    const [value = "", unit] = part.split("\u00a0");
    return { value, unit: unit ?? null };
  });
}

/** A number with its sign, its currency and its suffix, then at most one short word. */
const FIGURE = /^([<>~≈]?[+\-−]?[$€£]?\d[\d,]*(?:\.\d+)?[KMB%]?)(?:[ \u00a0]([\p{L}%]{1,10}))?$/u;

/** The value of a fact when it is a short figure ("18", "0 calls", "$26.42"); null for words. */
export function factFigure(text: string): { value: string; unit: string | null } | null {
  const [, value, unit] = FIGURE.exec(text.trim()) ?? [];
  return value ? { value, unit: unit ?? null } : null;
}

/** The lines of the grid, from zero: as many as have a label of their own. */
export function valueTicks(max: number, unit: MetricUnit): { value: number; label: string }[] {
  const upTo = (step: number) =>
    Array.from({ length: Math.floor(max / step + 1e-6) + 1 }, (_, index) => ({
      value: index * step,
      label: index === 0 ? "0" : formatMetric(index * step, unit),
    }));
  if (unit === "ms" && max > 60_000) {
    const step = TIME_STEPS.find((one) => max / one <= LINES);
    if (step) return upTo(step);
  }
  const whole = unit === "count" || unit === "tokens";
  // The scale is 1, 2 or 5 at the top (`niceCeil`): a fifth, or a quarter of a 2, is round.
  const lead = Math.round(max / 10 ** Math.floor(Math.log10(max) + 1e-9));
  for (const count of lead === 2 ? [4, 2, 1] : [LINES, 1]) {
    const step = max / count;
    if (whole && !Number.isInteger(step)) continue;
    const ticks = upTo(step);
    if (new Set(ticks.map(({ label }) => label)).size === ticks.length) return ticks;
  }
  return [{ value: 0, label: "0" }];
}

/**
 * The grid of a chart whose highest mark is `peak`: the lines of its scale up to the first one over
 * it, so the chart takes the room that it has. A score always shows its whole scale.
 */
export function gridUpTo({
  scaleMax,
  peak,
  unit,
}: {
  scaleMax: number;
  peak: number;
  unit: MetricUnit;
}): { top: number; ticks: { value: number; label: string }[] } {
  const all = valueTicks(scaleMax, unit);
  const end = unit === "score" ? -1 : all.findIndex(({ value }) => value > 0 && value >= peak);
  const last = all[end];
  return last ? { top: last.value, ticks: all.slice(0, end + 1) } : { top: scaleMax, ticks: all };
}

/** The dates under the chart, at most `target`, counted from the last one. */
export function timeTicks({
  buckets,
  bucket,
  target,
  now,
}: Omit<Readings, "values"> & { target: number; now: Date }): { index: number; label: string }[] {
  const all = axisTicks(buckets, bucket, Number.POSITIVE_INFINITY);
  const every = Math.max(1, Math.ceil(all.length / Math.max(1, target)));
  const today = now.toISOString().slice(0, 10);
  const oneDay = new Set(buckets.map(dayOf)).size === 1;
  return all
    .filter((_, position) => (all.length - 1 - position) % every === 0)
    .map(({ index, label }) => ({
      index,
      label: !(oneDay && bucket === "hour") && dayOf(buckets[index]) === today ? "Today" : label,
    }));
}

/** "Wed 30", or "Wed 30, 14:00 UTC" for an hour. */
export function dayName(start: string, bucket: MetricResult["bucket"]): string {
  const date = new Date(start);
  if (Number.isNaN(date.getTime())) return "";
  const day = `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()}`;
  return bucket === "hour" ? `${day}, ${start.slice(11, 16)} UTC` : day;
}

/** "2.6 s more than". A share changes by points. */
function changeWords(change: number, unit: MetricUnit): string {
  if (change === 0) return "The same as";
  const size = Math.abs(change);
  const text = unit === "ratio" ? points(size) : formatMetric(size, unit);
  // Too small to say.
  if (/^(<|0$|0\u00a0)/.test(text)) return "About the same as";
  return `${text} ${change > 0 ? "more" : "less"} than`;
}

function points(share: number): string {
  const size = formatMetric(share, "ratio").replace("%", "");
  return `${size}\u00a0${size === "1" ? "point" : "points"}`;
}

const dayOf = (start: string | undefined) => (start ?? "").slice(0, 10);

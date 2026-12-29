import { type ChSql, ch, param } from "@/lib/platform/clickhouse/read-sql";

/** The UTC days `from` to `to`, both included, as `YYYY-MM-DD`. */
export type DayRange = { from: string; to: string };

const DAY_MS = 86_400_000;

/** The days a ClickHouse `Date` holds: `toDate` of another one wraps to a day of these. */
const FIRST_DATE = "1970-01-01";
const LAST_DATE = "2149-06-05";

/**
 * The `spans` that started on these days. The table is partitioned by month and sorted by project
 * and `toDate(started_at)`, so with `project_id` this condition reads only those days. The index
 * is wrong for a day outside a `Date` (the clock of a sender was), so `toDate32` keeps it out.
 */
export function startedOn(range: DayRange): ChSql {
  const { from, to } = range;
  return isIndexed(range)
    ? ch`(started_at >= ${startOf(from)} AND started_at < ${startOf(addDays(to, 1))})`
    : ch`(toString(toDate32(started_at)) >= ${from} AND toString(toDate32(started_at)) <= ${to})`;
}

/** The `spans` that started on one of these days, as {@link startedOn}. */
export function startedOnOneOf(days: readonly string[]): ChSql {
  const sorted = [...days].sort();
  const range = { from: sorted[0] ?? FIRST_DATE, to: sorted.at(-1) ?? FIRST_DATE };
  if (!isIndexed(range)) return ch`toString(toDate32(started_at)) IN ${sorted}`;
  if (sorted.length <= 1) return startedOn(range);
  return ch`(${startedOn(range)} AND toDate(started_at) IN ${param(sorted, "Array(Date)")})`;
}

/** Whether the primary index of `spans` can find these days. */
export function isIndexed({ from, to }: DayRange): boolean {
  return from >= FIRST_DATE && to <= LAST_DATE;
}

export function addDays(day: string, days: number): string {
  return new Date(startOf(day).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

export function startOf(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

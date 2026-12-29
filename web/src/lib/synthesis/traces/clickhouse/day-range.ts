import { type ChSql, ch } from "@/lib/platform/clickhouse/read-sql";

/** The UTC days `from` to `to`, both included, as `YYYY-MM-DD`. */
export type DayRange = { from: string; to: string };

const DAY_MS = 86_400_000;

/**
 * The `spans` that started on these days. The table is partitioned by month and sorted by project
 * and day, so with `project_id` this condition reads only those days.
 */
export function startedOn({ from, to }: DayRange): ChSql {
  return ch`(started_at >= ${startOf(from)} AND started_at < ${startOf(addDays(to, 1))})`;
}

export function addDays(day: string, days: number): string {
  return new Date(startOf(day).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

export function startOf(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

import { type SQL, sql } from "drizzle-orm";

/** The days of a read window: what the sparklines of the agents and the MCP servers count by. */

interface Window {
  since: Date;
  /** Exclusive. */
  until: Date;
}

export interface DailyRow {
  key: string;
  day: number | string;
  count: number | string;
}

const DAY_MS = 86_400_000;

/** The days of the window: one sparkline point each. */
export function windowDays(window: Window): number {
  return Math.max(1, Math.ceil((window.until.getTime() - window.since.getTime()) / DAY_MS));
}

/** The counts per day of the window, oldest first, by key; 0 on a day with no row. */
export function dailySeries(rows: readonly DailyRow[], days: number): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const row of rows) {
    const day = Number(row.day);
    if (day < 0 || day >= days) continue;
    const values = out.get(row.key) ?? new Array(days).fill(0);
    values[day] += Number(row.count);
    out.set(row.key, values);
  }
  return out;
}

/** The window day (0 = the first) a timestamp falls in. */
export function dayOf(column: SQL, window: Window): SQL {
  return sql`floor(extract(epoch from (${column} - ${window.since.toISOString()}::timestamptz)) / 86400)::int`;
}

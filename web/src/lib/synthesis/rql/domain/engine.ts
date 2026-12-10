import type { RqlTableName } from "./catalog";

/**
 * Which engine runs an RQL query (ADR-0024, stage 4). Pure: the caller reads the switch. The
 * tables move in two steps: first those of `RQL_CLICKHOUSE_TABLES`, then `prompts` and
 * `tool_calls` (`RQL_CLICKHOUSE_LATER`), once their copy is checked in the shadow mode.
 */

export type RqlEngine = "postgres" | "clickhouse";

/** The tables RQL reads on ClickHouse when the switch is on. */
export const RQL_CLICKHOUSE_TABLES: readonly RqlTableName[] = [
  "traces",
  "sessions",
  "users",
  "events",
  "scores",
];

/** The tables that move next: on Postgres until then, also with the switch on. */
export const RQL_CLICKHOUSE_LATER: readonly RqlTableName[] = ["prompts", "tool_calls"];

export interface RqlEngineQuestion {
  table: RqlTableName;
  /** An alert rule's run: it reads the newest minutes by known time, which the copy trails. */
  alert: boolean;
  /** The compile result carries the checked query, which the ClickHouse printer needs. */
  checked: boolean;
  /** The switch `rqlClickhouse` is on for the subject, and ClickHouse is set up for RQL. */
  clickhouse: boolean;
}

export function rqlEngine({ table, alert, checked, clickhouse }: RqlEngineQuestion): RqlEngine {
  if (!clickhouse || alert || !checked) return "postgres";
  return RQL_CLICKHOUSE_TABLES.includes(table) ? "clickhouse" : "postgres";
}

/**
 * Whether two answers hold the same rows, in any order: the shadow mode compares the engines. A
 * number is compared to 9 significant digits, as two engines can add in another order.
 */
export function sameRows(left: readonly unknown[][], right: readonly unknown[][]): boolean {
  if (left.length !== right.length) return false;
  const key = (row: readonly unknown[]) =>
    JSON.stringify(
      row.map((cell) => (typeof cell === "number" ? Number(cell.toPrecision(9)) : cell)),
    );
  const a = left.map(key).sort();
  const b = right.map(key).sort();
  return a.every((row, i) => row === b[i]);
}

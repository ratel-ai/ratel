import type { ClickHouseClient } from "@clickhouse/client";
import { type SQL, sql } from "drizzle-orm";
import { type ChSql, ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";

/**
 * `trace_events` or `trace_event_hits` as the FROM item of a Postgres query whose other tables stay
 * in Postgres (ADR-0025, RTL-2267). Without a ClickHouse client it is the table itself, so the
 * query is the one Postgres ran before. With one, it is the rows ClickHouse holds for `where`,
 * as one JSON parameter read back with these columns and their Postgres types: the query reads
 * them as it read the table. Ask only for the columns the query uses, and a `where` as narrow as its own.
 */

type PgType = "uuid" | "text" | "int8" | "timestamptz" | "jsonb" | "float8";

const EVENT_COLUMNS = {
  id: "uuid",
  project_id: "uuid",
  type: "text",
  session_id: "text",
  occurred_at: "timestamptz",
  received_at: "timestamptz",
  trace_id: "text",
  span_id: "text",
  turn_id: "text",
  tool_id: "text",
  skill_id: "text",
  query: "text",
  payload: "jsonb",
} as const satisfies Record<string, PgType>;

const HIT_COLUMNS = {
  project_id: "uuid",
  trace_event_id: "uuid",
  rank: "int8",
  target_type: "text",
  target_id: "text",
  score: "float8",
} as const satisfies Record<string, PgType>;

export type TraceEventSqlColumn = keyof typeof EVENT_COLUMNS;
export type TraceEventHitSqlColumn = keyof typeof HIT_COLUMNS;

/** `trace_events` for a Postgres query: the table, or ClickHouse's rows for `where`. */
export function traceEventsFrom(
  client: ClickHouseClient | null,
  projectId: string,
  where: ChSql,
  columns: readonly TraceEventSqlColumn[],
): Promise<SQL> {
  return from(client, "trace_events", EVENT_COLUMNS, projectId, where, columns);
}

/** `trace_event_hits` for a Postgres query: the table, or ClickHouse's rows for `where`. */
export function traceEventHitsFrom(
  client: ClickHouseClient | null,
  projectId: string,
  where: ChSql,
  columns: readonly TraceEventHitSqlColumn[],
): Promise<SQL> {
  return from(client, "trace_event_hits", HIT_COLUMNS, projectId, where, columns);
}

async function from<C extends string>(
  client: ClickHouseClient | null,
  table: string,
  types: Record<C, PgType>,
  projectId: string,
  where: ChSql,
  columns: readonly C[],
): Promise<SQL> {
  if (!client) return sql.raw(table);
  const select = columns
    .map((column) =>
      types[column] === "timestamptz" ? `toString(${column}) AS ${column}` : column,
    )
    .join(", ");
  const rows = await chRows<Record<string, unknown>>(
    client,
    ch`SELECT ${raw(select)} FROM ${raw(table)} FINAL WHERE project_id = ${projectId} AND (${where})`,
  );
  const records = rows.map((row) =>
    Object.fromEntries(
      columns.map((column) => {
        const value = row[column];
        if (value == null) return [column, null];
        if (types[column] === "timestamptz") return [column, `${String(value)}+00`];
        if (types[column] === "jsonb") return [column, JSON.parse(String(value))];
        return [column, value];
      }),
    ),
  );
  const shape = sql.raw(columns.map((column) => `${column} ${types[column]}`).join(", "));
  return sql`(select * from jsonb_to_recordset(${JSON.stringify(records)}::jsonb) as v (${shape}))`;
}

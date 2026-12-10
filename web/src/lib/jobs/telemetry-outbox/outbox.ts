import { asc, eq, inArray, min, type SQL, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import type { getDb } from "@/lib/platform/db/client";
import { telemetryCopyCursors, telemetryOutbox } from "./schema";

type Db = ReturnType<typeof getDb>;
/** The database, or the writer's transaction (the change and its mark commit together). */
export type OutboxDb = Pick<Db, "insert" | "select" | "delete" | "execute">;

/**
 * The ClickHouse tables the copy keeps (ADR-0024) and the key of a row in each:
 * - `spans`, `logs`: the row id (`otel_spans.id`, `otel_logs.id`)
 * - `traces`, `trace_tasks`: the trace id
 * - `scores`: `<scorer id>:<trace id>`
 * - `scorers`: the scorer id
 * - `model_calls`: the `events.id`
 * - `tool_calls`: the `trace_events.id`
 */
export const COPIED_TABLES = [
  "spans",
  "logs",
  "traces",
  "scores",
  "scorers",
  "model_calls",
  "tool_calls",
  "trace_tasks",
] as const;
export type CopiedTable = (typeof COPIED_TABLES)[number];

export type ChangedRow = { projectId: string; key: string };

/** An outbox row a copy step read: `id` is what it deletes when its rows are in ClickHouse. */
export type OutboxEntry = ChangedRow & { id: number };

/** Rows per insert statement: one JSON parameter each. */
const MARK_CHUNK = 5_000;

/** What `markChanged` writes with: a transaction or anything that runs SQL. */
export type MarkDb = Pick<Db, "execute">;

/** Whether the copy runs: the deployment has a ClickHouse URL (`telemetry.clickhouse.url`). */
export function copyEnabled(): boolean {
  return Boolean(getConfig().telemetry.clickhouse.url);
}

/**
 * Notes that these rows of `table` changed in Postgres (added, changed in place or deleted), so its
 * copy step writes them to ClickHouse again. Call it on the transaction of the write: the mark
 * commits or rolls back with it. Without a ClickHouse URL it writes nothing.
 */
export async function markChanged(
  db: MarkDb,
  table: CopiedTable,
  rows: readonly ChangedRow[],
  enabled: boolean = copyEnabled(),
): Promise<void> {
  if (!enabled || rows.length === 0) return;
  const unique = new Map<string, ChangedRow>();
  for (const row of rows) unique.set(`${row.projectId}\0${row.key}`, row);
  const values = [...unique.values()].map((row) => ({ p: row.projectId, k: row.key }));
  for (let offset = 0; offset < values.length; offset += MARK_CHUNK) {
    const chunk = JSON.stringify(values.slice(offset, offset + MARK_CHUNK));
    await db.execute(sql`insert into telemetry_outbox (table_name, project_id, row_key)
      select ${table}, r.p, r.k from jsonb_to_recordset(${chunk}::jsonb) as r (p uuid, k text)`);
  }
}

/**
 * Like `markChanged`, for a write in SQL: marks the rows `select` returns, as
 * `(project_id uuid, row_key text)`, in one statement.
 */
export async function markChangedWhere(
  db: MarkDb,
  table: CopiedTable,
  select: ReturnType<typeof sql>,
  enabled: boolean = copyEnabled(),
): Promise<void> {
  if (!enabled) return;
  await db.execute(sql`insert into telemetry_outbox (table_name, project_id, row_key)
    select distinct ${table}, m.project_id, m.row_key from (${select}) as m (project_id, row_key)`);
}

/** The oldest `limit` marks of `table`. */
export async function readChanged(
  db: OutboxDb,
  table: CopiedTable,
  limit: number,
): Promise<OutboxEntry[]> {
  const rows = await db
    .select({
      id: telemetryOutbox.id,
      projectId: telemetryOutbox.projectId,
      key: telemetryOutbox.rowKey,
    })
    .from(telemetryOutbox)
    .where(eq(telemetryOutbox.tableName, table))
    .orderBy(asc(telemetryOutbox.id))
    .limit(limit);
  return rows;
}

/** Deletes the marks a copy step wrote to ClickHouse. */
export async function clearChanged(db: OutboxDb, ids: readonly number[]): Promise<void> {
  if (ids.length === 0) return;
  await db.delete(telemetryOutbox).where(inArray(telemetryOutbox.id, [...ids]));
}

/** How long the oldest mark of `table` has waited, in ms; 0 when there is none. */
export async function outboxLagMs(db: OutboxDb, table: CopiedTable): Promise<number> {
  const [row] = await db
    .select({
      lag: sql<
        string | null
      >`extract(epoch from (now() - ${min(telemetryOutbox.changedAt)})) * 1000`,
    })
    .from(telemetryOutbox)
    .where(eq(telemetryOutbox.tableName, table));
  return row?.lag == null ? 0 : Math.max(0, Math.round(Number(row.lag)));
}

/** Where a cursor copy is: the last `(received_at, id)` it copied, as Postgres text. */
export type CopyCursor = { receivedAt: string; rowId: string };

const START: CopyCursor = {
  receivedAt: "1970-01-01 00:00:00+00",
  rowId: "00000000-0000-0000-0000-000000000000",
};

export async function readCopyCursor(db: OutboxDb, step: string): Promise<CopyCursor> {
  const [row] = await db
    .select({ receivedAt: telemetryCopyCursors.receivedAt, rowId: telemetryCopyCursors.rowId })
    .from(telemetryCopyCursors)
    .where(eq(telemetryCopyCursors.step, step));
  return row ?? START;
}

export async function writeCopyCursor(
  db: OutboxDb,
  step: string,
  cursor: CopyCursor,
): Promise<void> {
  await db
    .insert(telemetryCopyCursors)
    .values({ step, receivedAt: cursor.receivedAt, rowId: cursor.rowId })
    .onConflictDoUpdate({
      target: telemetryCopyCursors.step,
      set: { receivedAt: cursor.receivedAt, rowId: cursor.rowId, updatedAt: sql`now()` },
      // Two ticks at once: the cursor only moves forward.
      setWhere: sql`(${telemetryCopyCursors.receivedAt}, ${telemetryCopyCursors.rowId}) < (excluded.received_at, excluded.row_id)`,
    });
}

/**
 * A data-changing statement that marks the rows it changed in the same statement: `change` is an
 * insert, update or delete that returns `(project_id, row_key)` (the key as text), and `ctes` are
 * the common table expressions it reads, if any. The statement returns the changed rows. Without
 * a ClickHouse URL it marks nothing.
 */
export function markChangedRows(
  table: CopiedTable,
  change: SQL,
  ctes?: SQL,
  enabled: boolean = copyEnabled(),
): SQL {
  return sql`with ${ctes ? sql`${ctes}, ` : sql``}changed_rows as (${change}),
    marked as (
      insert into telemetry_outbox (table_name, project_id, row_key)
      select ${table}, c.project_id, c.row_key from changed_rows c where ${enabled})
    select * from changed_rows`;
}

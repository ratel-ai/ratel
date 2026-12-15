import { bigint, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * The Postgres side of the telemetry store in ClickHouse (ADR-0025): the deleted projects, the
 * periodic jobs and the failed writes. ClickHouse is the only store of the trace data; these
 * tables are only the bookkeeping around it.
 */

/** Projects deleted in Postgres whose ClickHouse rows are still to delete. No foreign key: the project is gone. */
export const telemetryProjectDeletes = pgTable("telemetry_project_deletes", {
  projectId: uuid("project_id").primaryKey(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
});

/** When each periodic ClickHouse job (the reconciles, the retention) last ran, and what it found. */
export const telemetryCopyRuns = pgTable("telemetry_copy_runs", {
  name: text("name").primaryKey(),
  ranAt: timestamp("ran_at", { withTimezone: true }).notNull(),
  result: jsonb("result").$type<Record<string, unknown>>().notNull().default({}),
});

/**
 * The ClickHouse writes that failed after their tries, per ClickHouse table: how many (writes, and
 * the rows they held), the last failure and its error. The rows stay in Postgres; the reconcile or
 * a backfill writes them later.
 */
export const telemetryWriteFailures = pgTable("telemetry_write_failures", {
  tableName: text("table_name").primaryKey(),
  failures: bigint("failures", { mode: "number" }).notNull().default(0),
  rows: bigint("rows", { mode: "number" }).notNull().default(0),
  lastFailedAt: timestamp("last_failed_at", { withTimezone: true }).notNull().defaultNow(),
  lastError: text("last_error").notNull().default(""),
});

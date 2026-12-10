import {
  bigint,
  bigserial,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The keys of telemetry rows that changed in Postgres and that the ClickHouse copy has not read
 * yet (ADR-0024). A writer adds a row with `markChanged` in its own transaction; the copy step of
 * the table reads the batch, reads the rows again, writes them to ClickHouse as a new version (or
 * a delete, when the row is gone), then deletes the batch. Empty without a ClickHouse URL.
 */
export const telemetryOutbox = pgTable(
  "telemetry_outbox",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    // The ClickHouse table: spans, logs, traces, scores, scorers, model_calls, tool_calls, trace_tasks.
    tableName: text("table_name").notNull(),
    projectId: uuid("project_id").notNull(),
    // The row's identity in that table (`markChanged` documents each).
    rowKey: text("row_key").notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("telemetry_outbox_table_id_idx").on(t.tableName, t.id)],
);

/**
 * Where each cursor copy step is in its source (`otel_spans` and `otel_logs`): the last
 * `(received_at, id)` it copied. A string, not a Date: `received_at` has microseconds.
 */
export const telemetryCopyCursors = pgTable("telemetry_copy_cursors", {
  step: text("step").primaryKey(),
  receivedAt: timestamp("received_at", { withTimezone: true, mode: "string" }).notNull(),
  rowId: uuid("row_id").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A project's backfill to ClickHouse: it copies each day of each copied table, newest day first,
 * from `newest_day` to `oldest_day`. `next_day` is the day it does next; null when it is done. A
 * stopped backfill goes on from `next_day`.
 */
export const telemetryBackfills = pgTable("telemetry_backfills", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  newestDay: date("newest_day", { mode: "string" }).notNull(),
  oldestDay: date("oldest_day", { mode: "string" }).notNull(),
  nextDay: date("next_day", { mode: "string" }),
  rowsCopied: bigint("rows_copied", { mode: "number" }).notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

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

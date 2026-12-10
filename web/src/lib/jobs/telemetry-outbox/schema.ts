import { bigserial, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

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

import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The durable job queue (owned fragment of the upstream schema). A route or action inserts a
 * `queued` row and returns; the runner claims rows with `FOR UPDATE SKIP LOCKED`, runs the
 * handler the registry supplies for `kind`, and records the outcome.
 *
 * The partial unique indexes coalesce "at most one queued job of this kind per project": an
 * ingest route enqueues on every accepted batch and relies on `onConflictDoNothing`. A running
 * job does not block a new queued one, so a batch that lands mid-run still gets a follow-up.
 * The kinds are strings owned by higher layers; the indexes live here because they are the
 * table's, and a kind without one simply allows several queued rows. Keep them in step with
 * upstream `lib/db/schema.ts`.
 */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // A job kind the composition registry knows, e.g. "build_trace_turns" or "cluster_intents".
    kind: text("kind").notNull(),
    // "queued" | "running" | "done" | "error"
    status: text("status").notNull().default("queued"),
    payload: jsonb("payload"),
    result: jsonb("result"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("jobs_project_status_idx").on(t.projectId, t.status),
    index("jobs_status_created_idx").on(t.status, t.createdAt),
    uniqueIndex("jobs_build_trace_turns_queued_idx")
      .on(t.projectId, t.kind)
      .where(sql`${t.status} = 'queued' and ${t.kind} = 'build_trace_turns'`),
    uniqueIndex("jobs_compute_trace_signals_queued_idx")
      .on(t.projectId, t.kind)
      .where(sql`${t.status} = 'queued' and ${t.kind} = 'compute_trace_signals'`),
    uniqueIndex("jobs_label_workflows_queued_idx")
      .on(t.projectId, t.kind)
      .where(sql`${t.status} = 'queued' and ${t.kind} = 'label_workflows'`),
    uniqueIndex("jobs_explore_tool_usage_queued_idx")
      .on(t.projectId, t.kind)
      .where(sql`${t.status} = 'queued' and ${t.kind} = 'explore_tool_usage'`),
    uniqueIndex("jobs_craft_tools_queued_idx")
      .on(t.projectId, t.kind)
      .where(sql`${t.status} = 'queued' and ${t.kind} = 'craft_tools'`),
    // One pending draft per fix, queued or running (fix drafts, `lib/views/fix-drafts`).
    uniqueIndex("jobs_draft_fix_pending_idx")
      .on(t.projectId, sql`(${t.payload}->>'fixId')`)
      .where(sql`${t.kind} = 'draft_fix' and ${t.status} in ('queued', 'running')`),
    uniqueIndex("jobs_fold_intent_graph_queued_idx")
      .on(t.projectId, t.kind)
      .where(sql`${t.status} = 'queued' and ${t.kind} = 'fold_intent_graph'`),
    uniqueIndex("jobs_cluster_intents_queued_idx")
      .on(t.projectId, t.kind)
      .where(sql`${t.status} = 'queued' and ${t.kind} = 'cluster_intents'`),
    // The pacing read on every accepted batch ("did one finish in the last minute?") ranges on
    // finished_at, so it stays bounded as a project's finished runs accrue.
    index("jobs_fold_intent_graph_finished_idx")
      .on(t.projectId, t.finishedAt)
      .where(sql`${t.kind} = 'fold_intent_graph'`),
    index("jobs_cluster_intents_finished_idx")
      .on(t.projectId, t.finishedAt)
      .where(sql`${t.kind} = 'cluster_intents'`),
    // "When did this page's analysis last finish?": the newest done job of each kind behind a
    // page, one index probe per kind. jobs is never pruned, so a scan of a project's done rows
    // would grow without end.
    index("jobs_project_kind_done_idx")
      .on(t.projectId, t.kind, t.finishedAt)
      .where(sql`${t.status} = 'done'`),
  ],
);

export type Job = typeof jobs.$inferSelect;
export type NewJob = typeof jobs.$inferInsert;
export type JobStatus = "queued" | "running" | "done" | "error";

/**
 * Defaults this install decided once, when its migration ran (D11, RTL-1081). `data_retention`:
 * `on` for an install whose database had no project yet, `off` for one upgraded with data, so an
 * upgrade never starts deleting without the operator asking. `DATA_RETENTION_ENABLED` overrides it.
 */
export const installDefaults = pgTable("install_defaults", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }).defaultNow().notNull(),
});

import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";
import { traceSignalRuns } from "@/lib/readings/trace-signals/schema";

/**
 * Session issues as stored: what the Session issues rules (`readings/trace-problems`) found in a
 * project's sessions, one row per kind and subject, written by the signal run so a fix made from
 * an issue keeps its status and can be measured before and after. The Session issues page still
 * reads the events on load; this table is what Fixes reads. Written only with `sessionIssues` on.
 *
 * PRIVACY: no message text beyond the error fingerprint's template (ids, numbers and quoted
 * values already replaced), and no customer text. Sessions are kept by id only.
 */
export const traceSessionIssues = pgTable(
  "trace_session_issues",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // One of PROBLEM_KINDS in readings/trace-problems/types.ts.
    kind: text("kind").notNull(),
    // With the kind, what occurrences are added up by: a tool, a tool and an error fingerprint, a set of tools.
    subjectKey: text("subject_key").notNull(),
    toolIds: text("tool_ids").array().notNull().default([]),
    // "open" | "resolved" | "fixed", as trace_signals uses them. `muted` (a dismissed fix) is no
    // longer written: migration 0139 moved such rows to `open` with `fix_archived_at` set.
    status: text("status").notNull().default("open"),
    // When a person archived the issue, and who (a user's external id): the one mark of an archived
    // issue. Signal runs keep both, never reopen the row and never delete it.
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: text("archived_by"),
    // When a person archived (dismissed) only the issue's fix: the issue stays in the list.
    fixArchivedAt: timestamp("fix_archived_at", { withTimezone: true }),
    // "high" | "medium" | "low".
    severity: text("severity").notNull(),
    occurrences: integer("occurrences").notNull(),
    calls: integer("calls").notNull(),
    sessions: integer("sessions").notNull(),
    toolMs: bigint("tool_ms", { mode: "number" }).notNull(),
    argsBytes: bigint("args_bytes", { mode: "number" }).notNull(),
    // Null when none of its sessions sent a priced model call.
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    // The numbers, names and flags its sentences read (ProblemMetric values).
    metrics: jsonb("metrics")
      .$type<Record<string, number | string | boolean | null>>()
      .notNull()
      .default({}),
    // Error kinds: the fingerprint's key, its template, what it says went wrong, and whether it is a bare code.
    errorKey: text("error_key"),
    errorTemplate: text("error_template"),
    errorClass: text("error_class"),
    errorNoDetail: boolean("error_no_detail"),
    // Up to 5 sessions it was seen in, newest first.
    exampleSessionIds: text("example_session_ids").array().notNull().default([]),
    // The window the figures were read over.
    windowDays: integer("window_days").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    lastRunId: uuid("last_run_id").references(() => traceSignalRuns.id, {
      onDelete: "set null",
    }),
    // What its error message says to change, read by rules (an argument's name, a numeric limit, a tool id, an account's name). Never the message.
    hint: jsonb("hint").$type<Record<string, unknown>>(),
    // What it wastes, every call counted once (share, calls, time, bytes, tokens): the fix's expected effect.
    waste: jsonb("waste").$type<Record<string, unknown>>(),
    // When a person marked its fix as made, the issue's rates at that moment, and its rates since.
    fixedAt: timestamp("fixed_at", { withTimezone: true }),
    fixBaseline: jsonb("fix_baseline").$type<Record<string, unknown>>(),
    fixAfter: jsonb("fix_after").$type<Record<string, unknown>>(),
    // Consecutive runs that read the window without finding the issue.
    missedRuns: integer("missed_runs").notNull().default(0),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("trace_session_issues_project_kind_subject_idx").on(
      t.projectId,
      t.kind,
      t.subjectKey,
    ),
    index("trace_session_issues_project_status_idx").on(t.projectId, t.status),
  ],
);

export type TraceSessionIssueRow = typeof traceSessionIssues.$inferSelect;
export type NewTraceSessionIssueRow = typeof traceSessionIssues.$inferInsert;

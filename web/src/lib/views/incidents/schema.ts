import { sql } from "drizzle-orm";
import {
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";
import { alertDestinations, alertEvents, alertRules } from "@/lib/views/alerts/schema";
import type { AlertOperator, AlertWindow } from "@/lib/views/alerts/types";
import type {
  IncidentResolution,
  InvestigationCard,
  InvestigationSkipReason,
  InvestigationStatus,
} from "@/lib/views/incidents/types";

/**
 * One fire of an alert rule, open until its recovery (migration 0160). The evaluator writes it in
 * the transaction of the fire's and the recovery's `alert_events` rows. A rule has one open
 * incident at most: the one of its `firing`.
 */
export const alertIncidents = pgTable(
  "alert_incidents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // Null once the rule is deleted: the incident stays, with the rule's name and condition.
    ruleId: uuid("rule_id").references(() => alertRules.id, { onDelete: "set null" }),
    ruleName: text("rule_name").notNull(),
    query: jsonb("query").$type<unknown>().notNull(),
    operator: text("operator").$type<AlertOperator>().notNull(),
    threshold: doublePrecision("threshold").notNull(),
    windowMinutes: integer("window_minutes").$type<AlertWindow>().notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolution: text("resolution").$type<IncidentResolution>(),
    fireValue: doublePrecision("fire_value").notNull(),
    peakValue: doublePrecision("peak_value").notNull(),
    peakAt: timestamp("peak_at", { withTimezone: true }).notNull(),
    // Null once the history row is gone: pruned 90 days after it, or with its rule.
    fireEventId: uuid("fire_event_id").references(() => alertEvents.id, { onDelete: "set null" }),
    recoveryEventId: uuid("recovery_event_id").references(() => alertEvents.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    // The list: the open ones first, then the newest.
    index("alert_incidents_project_idx").on(t.projectId, t.openedAt),
    // The investigations' read of the last day's incidents, over every project (migration 0161).
    index("alert_incidents_opened_idx").on(t.openedAt),
    // One open incident per rule.
    uniqueIndex("alert_incidents_open_rule_idx").on(t.ruleId).where(sql`${t.resolvedAt} is null`),
    // The retention's read: the oldest resolved first.
    index("alert_incidents_resolved_idx").on(t.resolvedAt).where(sql`${t.resolvedAt} is not null`),
    // The pruned history sets these to null.
    index("alert_incidents_fire_event_idx").on(t.fireEventId),
    index("alert_incidents_recovery_event_idx").on(t.recoveryEventId),
    check("alert_incidents_operator_check", sql`${t.operator} in ('above', 'below')`),
    check("alert_incidents_window_check", sql`${t.windowMinutes} in (5, 15, 60, 1440)`),
    check(
      "alert_incidents_resolution_check",
      sql`(${t.resolvedAt} is null and ${t.resolution} is null) or (${t.resolvedAt} is not null and ${t.resolution} in ('recovered', 'rule_deleted'))`,
    ),
  ],
);

export type AlertIncidentRow = typeof alertIncidents.$inferSelect;

/**
 * What the project agent found about an incident (`alertInvestigation`, migration 0161): one row
 * per incident, from its fire. `pending` until the event triage run of the fire starts, `running`
 * while it works, then `done` (its finding), `failed` (the run failed or stopped) or `skipped`
 * (why in `skip_reason`). The run's thread, routine run and cards are kept by id: the agents own
 * them. It goes with its incident.
 */
export const alertIncidentInvestigations = pgTable(
  "alert_incident_investigations",
  {
    incidentId: uuid("incident_id")
      .primaryKey()
      .references(() => alertIncidents.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    status: text("status").$type<InvestigationStatus>().notNull(),
    skipReason: text("skip_reason").$type<InvestigationSkipReason>(),
    /** The finding, in Markdown: the run's last answer, or the triage's reason. */
    summary: text("summary"),
    /** Why the run failed or stopped, in words for a person. */
    error: text("error"),
    /** The `agent_routine_runs` row and the `agent_threads` row of the run (agents-owned). */
    routineRunId: uuid("routine_run_id"),
    threadId: uuid("thread_id"),
    /** The cards the run opened or updated, as they were when it ended. */
    cards: jsonb("cards").$type<InvestigationCard[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("alert_incident_investigations_project_idx").on(t.projectId),
    index("alert_incident_investigations_thread_idx").on(t.threadId),
    // The drain's reads: what waits, and what ended lately (its Slack replies).
    index("alert_incident_investigations_status_idx").on(t.status, t.createdAt),
    index("alert_incident_investigations_finished_idx")
      .on(t.finishedAt)
      .where(sql`${t.finishedAt} is not null`),
    check(
      "alert_incident_investigations_status_check",
      sql`${t.status} in ('pending', 'running', 'done', 'failed', 'skipped')`,
    ),
    check(
      "alert_incident_investigations_skip_check",
      sql`(${t.status} = 'skipped') = (${t.skipReason} is not null) and (${t.skipReason} is null or ${t.skipReason} in ('triage_no_action', 'agent_off', 'not_started'))`,
    ),
  ],
);

/**
 * The reply of an investigation in the Slack thread of its alert message, one per channel
 * destination: claimed before the post (`claimed_at`, one attempt counted), so two drains never
 * post it twice; `posted_at` once it arrived. A claim that outlived its drain is taken again, up to
 * the attempts' cap.
 */
export const alertInvestigationReplies = pgTable(
  "alert_investigation_replies",
  {
    incidentId: uuid("incident_id")
      .notNull()
      .references(() => alertIncidents.id, { onDelete: "cascade" }),
    destinationId: uuid("destination_id")
      .notNull()
      .references(() => alertDestinations.id, { onDelete: "cascade" }),
    attempts: integer("attempts").notNull().default(0),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    /** The reply's own `ts`, once posted. */
    ts: text("ts"),
    /** Slack's code of the last failed post. */
    error: text("error"),
  },
  (t) => [
    primaryKey({ columns: [t.incidentId, t.destinationId] }),
    index("alert_investigation_replies_destination_idx").on(t.destinationId),
  ],
);

export type AlertIncidentInvestigationRow = typeof alertIncidentInvestigations.$inferSelect;

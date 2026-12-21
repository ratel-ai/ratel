import { sql } from "drizzle-orm";
import {
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";
import { alertEvents, alertRules } from "@/lib/views/alerts/schema";
import type { AlertOperator, AlertWindow } from "@/lib/views/alerts/types";
import type { IncidentResolution } from "@/lib/views/incidents/types";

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

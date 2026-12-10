import { boolean, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/**
 * What a project redacts from the telemetry it receives. No row: nothing is redacted.
 *
 * `overrides` is `{ TYPE: boolean }` for the types switched against the preset. `hash_salt` keys
 * the `hashed` tokens to the project; it is made once and never leaves the server.
 * `custom_rules` is the project's own rules, readable: `[{ kind, label, values }]`.
 */
export const piiRedactionSettings = pgTable("pii_redaction_settings", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  preset: text("preset").notNull().default("standard"),
  overrides: jsonb("overrides").notNull().default({}),
  maskStyle: text("mask_style").notNull().default("label"),
  customRules: jsonb("custom_rules").notNull().default([]),
  hashSalt: text("hash_salt").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
});

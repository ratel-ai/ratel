import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";
import type { AttributeConcept } from "./concepts";
import type { DecisionMapping } from "./decision";

/**
 * The attribute keys a project sends a concept under (ADR-0026): one row per project and concept.
 * No row: the standard keys only.
 */
export const projectAttributeMappings = pgTable(
  "project_attribute_mappings",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // One of ATTRIBUTE_CONCEPTS. Text with no check, so a new concept needs no migration.
    concept: text("concept").$type<AttributeConcept>().notNull(),
    // Span or resource attribute keys, the first key first. Names only, never a value.
    keys: text("keys").array().notNull(),
    // What each key of the concept `decision` holds. Null for a concept that is a list of keys.
    decisions: jsonb("decisions").$type<DecisionMapping[]>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.concept] }),
    check("project_attribute_mappings_keys_check", sql`cardinality(${t.keys}) > 0`),
  ],
);

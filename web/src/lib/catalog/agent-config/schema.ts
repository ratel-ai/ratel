import { sql } from "drizzle-orm";
import {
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
import type { ModelSettings } from "./domain";

/**
 * A project's agent config (ADR-0019): its prompts and its model settings, written in the
 * console or over MCP and served to the SDK by `GET /v1/agent-config`. Both follow the skills
 * lifecycle: `status` goes draft → published → archived, `version` guards every edit
 * (compare-and-swap) and is the version a turn reports, and `name` is the kebab-case id the SDK
 * asks for, unique among a project's non-archived rows. Only published rows are served.
 */
export const prompts = pgTable(
  "prompts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    // The prompt as written, `{{name}}` variables included; the SDK fills them.
    text: text("text").notNull(),
    status: text("status").notNull().default("draft"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("prompts_project_name_active_idx")
      .on(t.projectId, t.name)
      .where(sql`${t.status} <> 'archived'`),
    index("prompts_project_status_idx").on(t.projectId, t.status),
  ],
);

/**
 * A named model setting: the provider, the model id and the settings the agent's model call
 * takes. Never a key: the customer's code builds the client with its own credentials.
 */
export const modelConfigs = pgTable(
  "model_configs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    settings: jsonb("settings").$type<ModelSettings>().notNull().default(sql`'{}'::jsonb`),
    status: text("status").notNull().default("draft"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("model_configs_project_name_active_idx")
      .on(t.projectId, t.name)
      .where(sql`${t.status} <> 'archived'`),
    index("model_configs_project_status_idx").on(t.projectId, t.status),
  ],
);

export type Prompt = typeof prompts.$inferSelect;
export type NewPrompt = typeof prompts.$inferInsert;
export type ModelConfig = typeof modelConfigs.$inferSelect;
export type NewModelConfig = typeof modelConfigs.$inferInsert;

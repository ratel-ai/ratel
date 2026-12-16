import { sql } from "drizzle-orm";
import {
  check,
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

/**
 * The history of each prompt (RTL-2303): one row for each version the `prompts` row had, and one
 * row for each candidate that is not published yet. A version row has the prompt's `version`
 * counter after the write and the text, the name, the description and the status of that time. A
 * candidate (`source = 'proposal'`) has no `version` until a person publishes it: it is never
 * served before that. The live `prompts` row stays the one that the SDK reads.
 *
 * `source` says what made the row: `create`, `edit`, `publish`, `archive`, `restore` (an older
 * version published again), `proposal` (a candidate, or the version that published it) or
 * `backfill` (the row of a prompt that existed before the history).
 */
export const promptVersions = pgTable(
  "prompt_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => prompts.id, { onDelete: "cascade" }),
    /** The prompt's counter after this write; null for a candidate that is not published. */
    version: integer("version"),
    /** The version that a candidate or a restore was made from. */
    baseVersion: integer("base_version"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    text: text("text").notNull(),
    /** The prompt's status at this version; null for a candidate that is not published. */
    status: text("status"),
    source: text("source").notNull(),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** When this version went live (it was published); null when it never did. */
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("prompt_versions_prompt_version_idx")
      .on(t.promptId, t.version)
      .where(sql`${t.version} is not null`),
    index("prompt_versions_project_prompt_idx").on(t.projectId, t.promptId, t.createdAt),
    check(
      "prompt_versions_source_check",
      sql`${t.source} in ('create', 'edit', 'publish', 'archive', 'restore', 'proposal', 'backfill')`,
    ),
    check(
      "prompt_versions_candidate_check",
      sql`(${t.version} is null) = (${t.status} is null)`,
    ),
  ],
);

export type Prompt = typeof prompts.$inferSelect;
export type NewPrompt = typeof prompts.$inferInsert;
export type PromptVersion = typeof promptVersions.$inferSelect;
export type ModelConfig = typeof modelConfigs.$inferSelect;
export type NewModelConfig = typeof modelConfigs.$inferInsert;

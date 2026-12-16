import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { prompts, promptVersions } from "@/lib/catalog/agent-config/schema";
import { projects } from "@/lib/platform/projects/schema";
import { codeAgents } from "@/lib/views/repositories/code-agents/schema";

/**
 * Proposed prompt edits (RTL-2303, `fixRequests`): one row per prompt and failure pattern, drafted
 * from failed runs that share one prompt version. Each is the fix `prompt:<id>` on Improvements.
 *
 * - `target` `catalog`: a Catalog prompt. `base_version` is its version counter; the candidate is
 *   an unpublished row of `prompt_versions` (`candidate_id`), served only after an explicit
 *   publish.
 * - `target` `code`: a prompt in the linked repository's code (`code_agents.prompts`).
 *   `base_version` is the commit the detection read. Approval opens a pull request (`pr_url`).
 *
 * `status`: `drafting` → `ready` | `failed` | `budget_refused`; a ready one becomes `published`
 * (catalog), `pr_open` (code) or `blocked` (a pull request could not be opened: `blocked_reason`),
 * and `superseded` when a new draft replaces it. One open proposal per prompt and pattern.
 */
export const promptEditProposals = pgTable(
  "prompt_edit_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // "catalog" | "code"
    target: text("target").notNull(),
    /** `catalog:<prompt id>` or `code:<code agent id>:<prompt name>`: the prompt whatever its version. */
    targetKey: text("target_key").notNull(),
    promptId: uuid("prompt_id").references(() => prompts.id, { onDelete: "cascade" }),
    codeAgentId: uuid("code_agent_id").references(() => codeAgents.id, { onDelete: "cascade" }),
    promptName: text("prompt_name").notNull(),
    /** The exact version the runs ran with and the draft changes: a counter, or a commit. */
    baseVersion: text("base_version").notNull(),
    baseText: text("base_text").notNull(),
    /** The proposed text; null while it is drafted. */
    candidateText: text("candidate_text"),
    candidateId: uuid("candidate_id").references(() => promptVersions.id, {
      onDelete: "set null",
    }),
    pattern: text("pattern").notNull(),
    /** Why the change, in one or two sentences, from the draft. */
    summary: text("summary").notNull().default(""),
    /** `{ traceIds, errors, failedRuns, windowDays }`: what the draft stands on. */
    evidence: jsonb("evidence").notNull().default(sql`'{}'::jsonb`),
    /**
     * Where the version of the runs comes from (`VersionSource`, ADR-0030): `sdk`, `text_match` or
     * `live_at_time`, the weakest of the runs.
     */
    versionSource: text("version_source").notNull().default("live_at_time"),
    status: text("status").notNull().default("drafting"),
    blockedReason: text("blocked_reason"),
    prUrl: text("pr_url"),
    publishedVersion: text("published_version"),
    model: text("model"),
    spendUsd: doublePrecision("spend_usd"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("prompt_edit_proposals_open_idx")
      .on(t.projectId, t.targetKey, t.pattern)
      .where(sql`${t.status} not in ('superseded', 'published')`),
    index("prompt_edit_proposals_project_idx").on(t.projectId, t.createdAt),
    check("prompt_edit_proposals_target_check", sql`${t.target} in ('catalog', 'code')`),
    check(
      "prompt_edit_proposals_version_source_check",
      sql`${t.versionSource} in ('sdk', 'text_match', 'live_at_time')`,
    ),
    check(
      "prompt_edit_proposals_status_check",
      sql`${t.status} in ('drafting', 'ready', 'failed', 'budget_refused', 'published', 'pr_open', 'blocked', 'superseded')`,
    ),
  ],
);

export type PromptEditProposalRow = typeof promptEditProposals.$inferSelect;
export type NewPromptEditProposalRow = typeof promptEditProposals.$inferInsert;

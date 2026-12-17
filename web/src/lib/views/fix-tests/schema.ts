import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The sandbox tests of proposed fixes (RTL-2304, `fixRequests`). A test runs one sandbox eval two
 * times on the same cases, with the prompt version that the fix was drafted on (the baseline) and
 * with the proposed version (the candidate), each pinned for its own runs only.
 *
 * `test_key` names the fix's versions and the eval it runs on (`domain/result.ts`, `testKeyParts`):
 * one test per fix and key, so a retry, a second reconcile or two people asking at the same time
 * start nothing new. A refused test (`refused`, with its code and message) stays, so the fix says
 * why; a person starts it again (`test_fix`), which replaces it.
 *
 * `fix_id` is the Fix model's composite id, so it is text and not a foreign key, as in the other
 * fix tables. The experiment ids are not foreign keys: the evals module owns its tables.
 */
export const fixTests = pgTable(
  "fix_tests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    fixId: text("fix_id").notNull(),
    testKey: text("test_key").notNull(),
    /** The fix's version key at the start: an automatic start skips a version a test has. */
    versionKey: text("version_key").notNull(),
    // "running" | "refused" | "completed"
    status: text("status").notNull(),
    // "no_eval" | "limit_reached" | the refusal of the eval run; set when refused
    refusalCode: text("refusal_code"),
    refusalMessage: text("refusal_message"),
    promptName: text("prompt_name").notNull(),
    evalId: uuid("eval_id"),
    evalName: text("eval_name"),
    trials: integer("trials").notNull().default(1),
    /** The pinned `prompt_versions` ids and their labels (`v3`, `candidate on v3`). */
    baselineVersionId: uuid("baseline_version_id").notNull(),
    baselineLabel: text("baseline_label").notNull(),
    candidateVersionId: uuid("candidate_version_id").notNull(),
    candidateLabel: text("candidate_label").notNull(),
    baselineExperimentId: uuid("baseline_experiment_id"),
    candidateExperimentId: uuid("candidate_experiment_id"),
    // "auto" or the person or key that asked
    startedBy: text("started_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("fix_tests_fix_key_idx").on(t.projectId, t.fixId, t.testKey),
    index("fix_tests_project_fix_idx").on(t.projectId, t.fixId, t.createdAt),
    index("fix_tests_running_idx").on(t.createdAt).where(sql`${t.status} = 'running'`),
    check("fix_tests_status_check", sql`${t.status} in ('running', 'refused', 'completed')`),
  ],
);

export type FixTestRow = typeof fixTests.$inferSelect;
export type NewFixTestRow = typeof fixTests.$inferInsert;

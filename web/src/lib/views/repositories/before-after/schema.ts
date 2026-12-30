import {
  bigint,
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

/**
 * The before/after of one pull request at one head commit (RTL-413):
 * which evals the change touches (`selection`), the version before and after, and one pair of eval
 * runs per selected eval (`runs`). A newer head commit of the same pull request supersedes the check
 * that still waits (`skipped`). A check that runs goes on to its end. `comment_id` is the PR comment
 * that shows it.
 */
export const pullRequestChecks = pgTable(
  "pull_request_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    repositoryId: bigint("repository_id", { mode: "number" }).notNull(),
    pullRequest: integer("pull_request").notNull(),
    headSha: text("head_sha").notNull(),
    baseSha: text("base_sha").notNull(),
    /** `CHECK_STATES`. */
    state: text("state").notNull(),
    /** Why it is skipped, failed or timed out; for the comment. */
    reason: text("reason"),
    /** The `Selection` of the change (`selection/select.ts`), without file contents. */
    selection: jsonb("selection"),
    beforeVersionId: uuid("before_version_id"),
    afterVersionId: uuid("after_version_id"),
    /** One entry per selected eval: its before and after experiment ids (`CheckRun`). */
    runs: jsonb("runs").notNull().default([]),
    commentId: bigint("comment_id", { mode: "number" }),
    /** While `waiting_image`: past it, the check is `timed_out`. */
    waitUntil: timestamp("wait_until", { withTimezone: true }),
    /**
     * The source build of the head commit that the check waits for (`Build on Ratel`), or null: the
     * check waits for a push of the customer's CI. No foreign key: the comment only links it.
     */
    sourceBuildId: uuid("source_build_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pull_request_checks_head_idx").on(
      t.projectId,
      t.repositoryId,
      t.pullRequest,
      t.headSha,
    ),
    index("pull_request_checks_state_idx").on(t.state),
  ],
);

export type PullRequestCheckRow = typeof pullRequestChecks.$inferSelect;

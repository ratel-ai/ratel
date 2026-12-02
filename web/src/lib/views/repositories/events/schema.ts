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
import type { GithubEventSummary, GithubEventType } from "./normalize";

/**
 * The GitHub events of a project's linked repositories, one row per delivery and project (decision
 * events-store, behind `githubRepositories`). A row holds the normalized fields and a small
 * `summary`, never the full payload. `code_agent_ids` are the code agents whose folders the
 * event's changed paths touch (a push only). The drain step `github_events_sweep` deletes the
 * rows older than 90 days.
 */
export const githubEvents = pgTable(
  "github_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    repositoryId: bigint("repository_id", { mode: "number" }).notNull(),
    /** GitHub's `X-GitHub-Delivery` id, or a hash of the payload when the request had none. */
    deliveryId: text("delivery_id").notNull(),
    type: text("type").$type<GithubEventType>().notNull(),
    action: text("action"),
    sha: text("sha"),
    branch: text("branch"),
    pullRequest: integer("pull_request"),
    actorLogin: text("actor_login"),
    environment: text("environment"),
    conclusion: text("conclusion"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    codeAgentIds: uuid("code_agent_ids").array().notNull().default([]),
    summary: jsonb("summary").$type<GithubEventSummary>().notNull().default({}),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("github_events_delivery_idx").on(t.projectId, t.deliveryId),
    index("github_events_project_occurred_idx").on(t.projectId, t.occurredAt),
    index("github_events_occurred_idx").on(t.occurredAt),
    // The agents' event source reads the deliveries in the order they came.
    index("github_events_received_idx").on(t.receivedAt, t.id),
  ],
);

export type GithubEventRow = typeof githubEvents.$inferSelect;

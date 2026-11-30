import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The agents' tables (ADR-0014): the threads of a project's agent, their messages, and one usage
 * record per model call. Users are the edition's identities: their ids are text, with no foreign
 * key, as elsewhere in the core.
 */

/**
 * One conversation with a project's agent. Every member of the project's organization may write
 * in it. `status` is `running` while a run works on it (the thread is open), and `idle`, `failed`
 * or `stopped` otherwise. `runJobId` is the `agent_run` job that works on it.
 */
export const agentThreads = pgTable(
  "agent_threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull(),
    /** `project`: the Project Agent. The User Agent's threads come later. */
    agent: text("agent").notNull().default("project"),
    title: text("title").notNull(),
    // "idle" | "running" | "failed" | "stopped"
    status: text("status").notNull().default("idle"),
    runJobId: uuid("run_job_id"),
    /** The last heartbeat of the run in progress; the reaper spares a run with a fresh one. */
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    /** Why the last run failed or stopped, in words for the thread. */
    lastError: text("last_error"),
    /** The trace id of the last run's `invoke_agent` span, in Ratel's own project. */
    traceId: text("trace_id"),
    /** Who opened the thread; null for a thread the agent opened itself. */
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_threads_project_last_message_idx").on(t.projectId, t.lastMessageAt),
    index("agent_threads_status_idx").on(t.status),
  ],
);

/**
 * One message of a thread. `author` is `human` (with `authorId`), `agent` or `system`. `parts` are
 * the message's content: text, compact tool calls and acknowledgements (`threads/types.ts`).
 * `handledAt` is set when a run takes a human message, so each one is answered once.
 */
export const agentMessages = pgTable(
  "agent_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => agentThreads.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // "human" | "agent" | "system"
    author: text("author").notNull(),
    authorId: text("author_id"),
    /** The author as the thread shows them, when they wrote it: a name, an email, or a key. */
    authorName: text("author_name"),
    parts: jsonb("parts").notNull(),
    /** The `agent_run` job that wrote it, or that took it for a human message. */
    runJobId: uuid("run_job_id"),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("agent_messages_thread_created_idx").on(t.threadId, t.createdAt)],
);

/**
 * One model call of an agent: who it is billed to (the organization, and the user when a person
 * started the work), which agent and thread, the model, the tokens and the cost.
 */
export const agentUsage = pgTable(
  "agent_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    /** The person who started the work; null for the agent's own work. */
    userId: text("user_id"),
    agent: text("agent").notNull(),
    threadId: uuid("thread_id").references(() => agentThreads.id, { onDelete: "set null" }),
    runJobId: uuid("run_job_id"),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cachedTokens: integer("cached_tokens").notNull().default(0),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_usage_organization_created_idx").on(t.organizationId, t.createdAt),
    index("agent_usage_project_created_idx").on(t.projectId, t.createdAt),
  ],
);

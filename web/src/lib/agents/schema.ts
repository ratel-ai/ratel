import { sql } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The agents' tables (ADR-0014): the threads of a project's agent, their messages, one usage
 * record per model call, and the cards of "Needs you" with their links and each member's state. Users are the edition's identities: their ids are text, with no foreign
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

/**
 * One card of "Needs you" (spec section 8): a `proposal` with one operation call to run, or a
 * `notification` to ack. Its shared state follows `cards/domain.ts`. `resolvedBy`, `resolvedVia`
 * and `resolvedAt` are the first resolution: who, on which surface (`ui`, `slack` or `mcp`), and
 * when. A finding with the `dedupeKey` of a live card (open or applying) updates it; the partial
 * unique index keeps one live card per key.
 */
export const agentCards = pgTable(
  "agent_cards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull(),
    agent: text("agent").notNull().default("project"),
    // "proposal" | "notification"
    kind: text("kind").notNull(),
    // "open" | "applying" | "resolved" | "failed" | "acknowledged" | "superseded" | "expired"
    status: text("status").notNull().default("open"),
    // "accepted" | "rejected", once a person resolved a proposal
    outcome: text("outcome"),
    // "info" | "low" | "medium" | "high" | "critical"
    severity: text("severity").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    /** Why it matters to the team. */
    why: text("why"),
    /** What the card stands on: labelled facts with optional references (`cards/types.ts`). */
    evidence: jsonb("evidence").notNull().default(sql`'[]'::jsonb`),
    /** A reference to something the console renders: a widget definition, traces, an eval. */
    visual: jsonb("visual"),
    /** A proposal's operation call: `{ operationId, params }`; null for a notification. */
    action: jsonb("action"),
    dedupeKey: text("dedupe_key"),
    /** The card's one thread: where it was proposed, and where "Talk to the agent" leads. */
    threadId: uuid("thread_id")
      .notNull()
      .references(() => agentThreads.id, { onDelete: "cascade" }),
    /** The `agent_run` job that made it; null for a card made outside a run. */
    runJobId: uuid("run_job_id"),
    /** How many findings made or updated it. */
    findings: integer("findings").notNull().default(1),
    resolvedBy: text("resolved_by"),
    /** The resolver as the card shows them, when they resolved it. */
    resolvedByName: text("resolved_by_name"),
    // "ui" | "slack" | "mcp"
    resolvedVia: text("resolved_via"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    /** A rejection's feedback, in the member's words. */
    feedback: text("feedback"),
    /** Why an accepted operation failed, in words for the card. */
    failure: text("failure"),
    /** The operation's result once it ran. */
    result: jsonb("result"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_cards_project_status_idx").on(t.projectId, t.status),
    index("agent_cards_project_created_idx").on(t.projectId, t.createdAt),
    uniqueIndex("agent_cards_live_dedupe_key")
      .on(t.projectId, t.dedupeKey)
      .where(sql`${t.status} in ('open', 'applying') and ${t.dedupeKey} is not null`),
  ],
);

/**
 * A link between two cards of one project: `context_for` (the `from` card holds what the `to` card
 * needs; it sorts next to it) or `supersedes` (the `from` card took the `to` card's place).
 */
export const agentCardLinks = pgTable(
  "agent_card_links",
  {
    fromCardId: uuid("from_card_id")
      .notNull()
      .references(() => agentCards.id, { onDelete: "cascade" }),
    toCardId: uuid("to_card_id")
      .notNull()
      .references(() => agentCards.id, { onDelete: "cascade" }),
    // "context_for" | "supersedes"
    kind: text("kind").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.fromCardId, t.toCardId, t.kind] }),
    index("agent_card_links_to_idx").on(t.toCardId),
  ],
);

/**
 * One member's state of one card: `unseen`, `seen`, `deferred` (until `deferredUntil`), `skipped`,
 * `acked` or `resolved_by_me`. It changes only that member's list (D22); no row reads as `unseen`.
 */
export const agentCardUserStates = pgTable(
  "agent_card_user_states",
  {
    cardId: uuid("card_id")
      .notNull()
      .references(() => agentCards.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    status: text("status").notNull(),
    deferredUntil: timestamp("deferred_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.cardId, t.userId] }),
    index("agent_card_user_states_user_idx").on(t.userId),
  ],
);

/** One member's card settings, across projects. No row reads as the defaults. */
export const agentUserSettings = pgTable("agent_user_settings", {
  userId: text("user_id").primaryKey(),
  /** Show the cards that other members resolved, to ack them (8.5); on by default. */
  showResolvedByOthers: boolean("show_resolved_by_others").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One state change an agent made (spec section 11): the acting agent, the person who approved it
 * and on which surface, the consent (an accepted card or a command in a thread), the operation
 * call, and the state before and after. `approverId` is stored now, so per-person approval rights
 * need no migration later.
 */
export const agentAuditEntries = pgTable(
  "agent_audit_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull(),
    /** `project`: the Project Agent, which acts as the project's service identity. */
    agent: text("agent").notNull(),
    approverId: text("approver_id").notNull(),
    approverName: text("approver_name"),
    // "ui" | "slack" | "mcp"
    surface: text("surface").notNull(),
    // "proposal" | "command"
    consent: text("consent").notNull(),
    cardId: uuid("card_id").references(() => agentCards.id, { onDelete: "set null" }),
    threadId: uuid("thread_id").references(() => agentThreads.id, { onDelete: "set null" }),
    /** The command's message, for a `command` consent. */
    messageId: uuid("message_id"),
    operationId: text("operation_id").notNull(),
    /** The call's params, secrets never stored. */
    params: jsonb("params").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    // "ok" | "failed"
    outcome: text("outcome").notNull(),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_audit_entries_project_created_idx").on(t.projectId, t.createdAt),
    index("agent_audit_entries_card_idx").on(t.cardId),
  ],
);

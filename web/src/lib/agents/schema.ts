import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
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
 * The agents' tables (ADR-0016): the threads of a project's agent, their messages, one usage
 * record per model call, and the cards of "Needs you" with their links and each member's state. Users are the edition's identities: their ids are text, with no foreign
 * key, as elsewhere in the core.
 */

/**
 * One conversation with an agent. A Project Agent's thread (`agent` `project`) is the project's:
 * every member of its organization may write in it. A User Agent's thread (`agent` `user`) is
 * its user's only (`userId`); its `projectId` is only its home, where its run job queues: it
 * grants nothing, as the User Agent acts with its user's memberships. `status` is `running`
 * while a run works on it (the thread is open), and `idle`, `failed` or `stopped` otherwise.
 * `runJobId` is the `agent_run` job that works on it.
 */
export const agentThreads = pgTable(
  "agent_threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull(),
    // "project" | "user"
    agent: text("agent").notNull().default("project"),
    /** The User Agent's user, for a `user` thread. */
    userId: text("user_id"),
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
    /**
     * The one member who sees a Project Agent thread (a background ask, plan decision
     * private-cards); null: every member of the project sees it.
     */
    privateTo: text("private_to"),
    /**
     * The one organization a User Agent thread reaches: a thread from a Slack DM reaches the
     * organization of that workspace only, as its answer goes there. Null: every organization of
     * its user (MCP).
     */
    reachOrganizationId: uuid("reach_organization_id"),
    /**
     * `chat`: the agent answers in the thread, and a change goes through a proposal card.
     * `interactive`: a member works with the agent on a console page; it answers in the thread,
     * makes no card, and an `act` call waits for the member's approval in the thread
     * (`agent_approvals`).
     */
    mode: text("mode").notNull().default("chat"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_threads_project_last_message_idx").on(t.projectId, t.lastMessageAt),
    index("agent_threads_status_idx").on(t.status),
    index("agent_threads_user_last_message_idx")
      .on(t.userId, t.lastMessageAt)
      .where(sql`${t.userId} is not null`),
  ],
);

/**
 * One message of a thread. `author` is `human` (with `authorId`), `agent`, `system` or `routine`
 * (the first message of a routine's run). `parts` are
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
 * started the work), which agent and thread, the model, the tokens and the cost. A User Agent
 * works across organizations: its record names the organization it worked on, and
 * `organizationGuess` marks a best guess when no tool call named one yet.
 */
export const agentUsage = pgTable(
  "agent_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    organizationGuess: boolean("organization_guess").notNull().default(false),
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
    /**
     * The card's audience: the one member who sees it (a card of a private thread), or null for
     * the project. A private card is never posted to Slack.
     */
    privateTo: text("private_to"),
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
 * A member's dismiss of a card that Ratel itself shows in "Needs you" (`cards/setup.ts`).
 * That card has no row in `agent_cards`, and what it asks for is the whole organization's, so the
 * dismiss is per member and organization. Migration 0162.
 */
export const agentSetupCardDismissals = pgTable(
  "agent_setup_card_dismissals",
  {
    organizationId: uuid("organization_id").notNull(),
    userId: text("user_id").notNull(),
    // "connect_github", or "cache_usage:<project id>"
    card: text("card").notNull(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.userId, t.card] })],
);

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
    // "ui" | "slack" | "mcp" | "agent" (a command a member wrote in a thread) | "interactive"
    surface: text("surface").notNull(),
    // "proposal" | "command" | "member" (a member's own change of a routine) | "approval" (inline)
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

/**
 * An `act` call of an interactive run, waiting for the member's approval in its thread. The call
 * (`operationId`, `params`) is fixed once created; secrets are never in it. `status`: `pending`
 * until the member decides; `applying` while an approval runs it as the Project Agent, then
 * `approved` or `failed`; `denied`; `expired` when the run ended or stopped waiting first.
 */
export const agentApprovals = pgTable(
  "agent_approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => agentThreads.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull(),
    runJobId: uuid("run_job_id"),
    operationId: text("operation_id").notNull(),
    params: jsonb("params").notNull(),
    status: text("status").notNull().default("pending"),
    decidedBy: text("decided_by"),
    decidedName: text("decided_name"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** The operation's result after an approval, as dispatch returned it. */
    result: jsonb("result"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("agent_approvals_thread_idx").on(t.threadId, t.createdAt)],
);

/**
 * A UI command of an interactive run: the agent's page
 * tools write one, the member's browser takes it through its polling, runs it on the page and
 * writes the result. `kind`: `read_page`, `go_to_page`, `focus_element`, `pin_comment` or
 * `run_page_action`. `status`: `pending`, then `done` or `failed` (by the browser) or `expired`
 * (no browser answered in time). `result` holds the page context after the command.
 */
export const agentUiCommands = pgTable(
  "agent_ui_commands",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => agentThreads.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    runJobId: uuid("run_job_id"),
    kind: text("kind").notNull(),
    target: text("target"),
    params: jsonb("params").notNull(),
    status: text("status").notNull().default("pending"),
    result: jsonb("result"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    doneAt: timestamp("done_at", { withTimezone: true }),
  },
  (t) => [index("agent_ui_commands_thread_status_idx").on(t.threadId, t.status)],
);

/**
 * One routine of an agent (spec 6.1): work that runs on a schedule (`periodic`, a cron in a time
 * zone), on events (`triggered`) or only when a member runs it (`manual`). A run is an `agent_run`
 * job in a new thread, with the routine's instructions, its tool classes and its budget.
 * `origin` is `system` (installed on each project), `agent` (an accepted proposal) or `user` (a
 * member wrote it on the console, in a thread or through MCP). `scope` is `project` (the Project
 * Agent's, shared by the team) or `user` (one member's own, `userId`). `nextRunAt` is the next
 * due slot of a `periodic` routine; the drain step enqueues it when it is due.
 */
export const agentRoutines = pgTable(
  "agent_routines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull(),
    // "project" | "user"
    scope: text("scope").notNull().default("project"),
    /**
     * `project`: the Project Agent runs it. `user`: the User Agent of `userId` runs it, in its own
     * thread; its project is the User Agent's home, where the run queues.
     */
    agent: text("agent").notNull().default("project"),
    /** The member whose routine it is, for a `user` routine. */
    userId: text("user_id"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    instructions: text("instructions").notNull(),
    // "periodic" | "triggered" | "manual"
    kind: text("kind").notNull(),
    /** A five-field cron, for a `periodic` routine. */
    schedule: text("schedule"),
    /** The triggers of a `triggered` routine (`routines/triggers.ts`). */
    triggers: jsonb("triggers").notNull().default(sql`'[]'::jsonb`),
    /** The last outbox event (`agent_events.seq`) the triggers read. */
    eventCursor: bigint("event_cursor", { mode: "number" }).notNull().default(0),
    /** The IANA time zone of the schedule. */
    timeZone: text("time_zone").notNull().default("UTC"),
    /** The tool classes a run may use: `read`, `propose`. */
    toolClasses: jsonb("tool_classes").notNull().default(sql`'["read","propose"]'::jsonb`),
    /** Where the run's output goes: `needs_you`, later Slack. */
    outputChannels: jsonb("output_channels").notNull().default(sql`'["needs_you"]'::jsonb`),
    // "system" | "agent" | "user"
    origin: text("origin").notNull(),
    /** A system routine's key (`routines/system/`): one of each per project. */
    systemKey: text("system_key"),
    /** Who owns it: the member who wrote it or accepted it; null for a system routine. */
    ownerId: text("owner_id"),
    ownerName: text("owner_name"),
    enabled: boolean("enabled").notNull().default(true),
    budgetUsd: doublePrecision("budget_usd").notNull(),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_routines_project_idx").on(t.projectId),
    uniqueIndex("agent_routines_project_system_key")
      .on(t.projectId, t.systemKey)
      .where(sql`${t.systemKey} is not null`),
    index("agent_routines_due_idx")
      .on(t.nextRunAt)
      .where(sql`${t.enabled} and ${t.kind} = 'periodic'`),
  ],
);

/**
 * One run of a routine (spec 6.5): what started it (`schedule`, `manual`, `event`), the due slot
 * of a scheduled run or the window of an event run, its key (one run per routine and key: the
 * unique index; null for a manual run), the events it received, its `agent_run` job and
 * thread. How it went is read from them: the status, steps and error from the job and its
 * result, the cost from the usage records, the cards and the trace from the thread.
 */
export const agentRoutineRuns = pgTable(
  "agent_routine_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    routineId: uuid("routine_id")
      .notNull()
      .references(() => agentRoutines.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // "schedule" | "manual" | "event"
    trigger: text("trigger").notNull(),
    /** The due slot of a scheduled run, or the window start of an event run. */
    slot: timestamp("slot", { withTimezone: true }),
    /** `schedule:<slot>` or `event:<trigger>:<window>`: one run per key. Null for a manual run. */
    runKey: text("run_key"),
    /** The outbox events an event run received, oldest first. */
    events: jsonb("events").notNull().default(sql`'[]'::jsonb`),
    /** The member who ran it by hand. */
    requestedBy: text("requested_by"),
    jobId: uuid("job_id").notNull(),
    threadId: uuid("thread_id").references(() => agentThreads.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_routine_runs_routine_created_idx").on(t.routineId, t.createdAt),
    uniqueIndex("agent_routine_runs_routine_key").on(t.routineId, t.runKey),
    uniqueIndex("agent_routine_runs_job").on(t.jobId),
  ],
);

/**
 * One normalized event of the outbox (spec 5.2): what happened in a project, from one source
 * (`alerts`, `scorers`, `traces`; later integrations add theirs). High-volume sources write one
 * event per window, never one per trace. `dedupeKey` is unique per project, so a source that sees
 * the same thing twice writes it once. `seq` orders the outbox for the readers (the triggers).
 */
export const agentEvents = pgTable(
  "agent_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    type: text("type").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    /** What it is about: `{ kind, id }` references (trace, scorer, alert rule, dashboard…). */
    subjects: jsonb("subjects").notNull().default(sql`'[]'::jsonb`),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    // "info" | "low" | "medium" | "high" | "critical": a hint, the routine decides.
    severity: text("severity").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("agent_events_project_dedupe_key").on(t.projectId, t.dedupeKey),
    uniqueIndex("agent_events_seq").on(t.seq),
    index("agent_events_project_occurred_idx").on(t.projectId, t.occurredAt),
    index("agent_events_created_idx").on(t.createdAt),
  ],
);

/**
 * Where an event source that reads a growing table stopped: one row per source, with the source's
 * own position (the `github` source: the received time and id of the last delivery it wrote to
 * the outbox). The source moves it only after its events are in the outbox.
 */
export const agentEventCursors = pgTable("agent_event_cursors", {
  source: text("source").primaryKey(),
  position: text("position").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The scorers the scorer watch knows (spec 6.4), per project: the scorer events source compares
 * them with `trace_scorers` to see a scorer added, changed or removed, and updates them once the
 * events are in the outbox.
 */
export const agentScorerWatch = pgTable(
  "agent_scorer_watch",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    scorerId: uuid("scorer_id").notNull(),
    name: text("name").notNull(),
    /** The scorer's `updated_at` when the watch last saw it. */
    scorerUpdatedAt: timestamp("scorer_updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.scorerId] })],
);

/**
 * What the agents remember (spec section 7, D23): durable facts and the team's feedback. A
 * `project` item is the project's and every member sees it; a `user` item is one member's only.
 * `source` says where it came from (`thread`, `card` or `user`), `findingKey` ties the feedback of
 * a card to its finding, so the next run on the same finding finds it. An item stops counting at
 * `expiresAt`: old items expire, and a contradicted one expires at once.
 */
export const agentMemoryItems = pgTable(
  "agent_memory_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull(),
    // "project" | "user"
    scope: text("scope").notNull(),
    /** The member whose item it is, for a `user` item. */
    userId: text("user_id"),
    // "fact" | "feedback"
    kind: text("kind").notNull(),
    content: text("content").notNull(),
    // "thread" | "card" | "user"
    source: text("source").notNull(),
    /** The thread or the card it came from. */
    sourceId: uuid("source_id"),
    /** The finding a card's feedback is about: its dedupe key, else its title. */
    findingKey: text("finding_key"),
    // "reject" | "skip" | "accept", for a card's feedback
    signal: text("signal"),
    /** From 0 to 1: a reject with feedback is strong, a skip weak. */
    confidence: doublePrecision("confidence").notNull(),
    /** Who wrote it: a member, or `project-agent`. */
    authorId: text("author_id").notNull(),
    authorName: text("author_name"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_memory_items_project_idx").on(t.projectId, t.scope, t.userId),
    index("agent_memory_items_finding_idx")
      .on(t.projectId, t.findingKey)
      .where(sql`${t.findingKey} is not null`),
  ],
);

/**
 * The one Slack channel where a project's cards go (D25). An admin picks it; none means the
 * cards stay in the console. The workspace is the organization's one connection.
 */
export const agentSlackChannels = pgTable("agent_slack_channels", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  organizationId: uuid("organization_id").notNull(),
  channelId: text("channel_id").notNull(),
  channelName: text("channel_name").notNull(),
  setBy: text("set_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The one Slack message of a card. A row with no `ts` is a post under way: it keeps a second post
 * of the same card out. The message is updated in place when the card changes.
 */
export const agentCardSlackMessages = pgTable(
  "agent_card_slack_messages",
  {
    cardId: uuid("card_id")
      .primaryKey()
      .references(() => agentCards.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text("ts"),
    postedAt: timestamp("posted_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("agent_card_slack_messages_project_idx").on(t.projectId)],
);

/**
 * One agent-to-agent request (spec 3.3): a User Agent asks a Project Agent (`ask`), or a Project
 * Agent asks a user's agent to tell its user something (`notify`). It names the sender and the
 * target agent, the person it acts for, the intent, the payload and its origin thread (the
 * correlation id). An `ask` opens `targetThreadId` in the target agent; its answer goes back to
 * the origin thread. `hop` counts the requests in a chain: a request sent from a thread that a
 * request opened is one hop more, and the loop guard refuses past the limit. A refused request
 * is not stored: the refusal is the sender's tool result in its thread.
 */
export const agentRequests = pgTable(
  "agent_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // "user" | "project"
    senderAgent: text("sender_agent").notNull(),
    /** The sending agent's key: `user:<userId>` or `project:<projectId>`, for the rate limit. */
    senderKey: text("sender_key").notNull(),
    // "user" | "project"
    targetAgent: text("target_agent").notNull(),
    /** The target Project Agent's project, for an `ask`. */
    targetProjectId: uuid("target_project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    /** The target User Agent's user, for a `notify`. */
    targetUserId: text("target_user_id"),
    /** The organization the request works in: the target project's, or the sender's. */
    organizationId: uuid("organization_id").notNull(),
    /** The person the request acts for; null for the agent's own work. */
    actingUserId: text("acting_user_id"),
    // "ask" | "notify"
    intent: text("intent").notNull(),
    /** `{ text }`: the question or the message, written by an agent. */
    payload: jsonb("payload").notNull(),
    /** The correlation id: the sender's thread, where the exchange shows. */
    originThreadId: uuid("origin_thread_id")
      .notNull()
      .references(() => agentThreads.id, { onDelete: "cascade" }),
    /** The thread the request opened in the target agent, for an `ask`. */
    targetThreadId: uuid("target_thread_id").references(() => agentThreads.id, {
      onDelete: "set null",
    }),
    hop: integer("hop").notNull(),
    // "pending" | "answered" | "delivered" | "failed"
    status: text("status").notNull(),
    /** The target's answer, for an `ask`. */
    answer: text("answer"),
    /** Why it failed, in words for the thread. */
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("agent_requests_sender_created_idx").on(t.senderKey, t.createdAt),
    index("agent_requests_origin_idx").on(t.originThreadId),
    index("agent_requests_target_thread_idx").on(t.targetThreadId),
    index("agent_requests_target_user_status_idx")
      .on(t.targetUserId, t.status)
      .where(sql`${t.targetUserId} is not null`),
  ],
);

/**
 * Where a user talks to their own agent in Slack (D17): the DM with the Ratel bot, one per user.
 * The bot answers the DM there, and posts the results of the user's routines and the project
 * agents' notes there. `threadId` is the User Agent thread that the DM continues.
 */
export const agentUserSlackDms = pgTable("agent_user_slack_dms", {
  /** The person's external id, as the agents key people. */
  userId: text("user_id").primaryKey(),
  /** The organization whose Slack connection the DM came through: its bot token posts. */
  organizationId: uuid("organization_id").notNull(),
  teamId: text("team_id").notNull(),
  slackUserId: text("slack_user_id").notNull(),
  /** The DM's channel id (`D…`). */
  channelId: text("channel_id").notNull(),
  threadId: uuid("thread_id").references(() => agentThreads.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/**
 * What a model said about one stored session issue (`trace_session_issues`), one row per issue
 * (its kind and subject): whether it is real, what causes it, a yes or no question that is true in
 * a session where the cause holds, and what fixes it, with the steps of the sessions it cites. A
 * new finding for the same issue replaces the old one. Written only with `sessionIssueModel` on.
 *
 * PRIVACY: no prompt text and no message text. The model's own words (problem, cause, check, fix)
 * and ids (sessions, events) only.
 */
export const sessionIssueFindings = pgTable(
  "session_issue_findings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    issueKind: text("issue_kind").notNull(),
    subjectKey: text("subject_key").notNull(),
    // A hash of the issue's facts when it was judged: an issue whose facts did not change is not judged again.
    factsHash: text("facts_hash").notNull(),
    // "real" | "normal" | "unclear". An answer with no valid citation is "unclear".
    verdict: text("verdict").notNull(),
    problem: text("problem").notNull(),
    cause: text("cause"),
    checkQuestion: text("check_question"),
    // { what, steps } or null.
    fix: jsonb("fix").$type<{ what: string; steps: string[] } | null>(),
    // The sessions the judge was shown (ids only): the check of the cause never asks one of them.
    readSessionIds: text("read_session_ids").array().notNull().default([]),
    // The cited steps that belong to the issue: [{ sessionId, eventId }].
    citations: jsonb("citations")
      .$type<Array<{ sessionId: string; eventId: string }>>()
      .notNull()
      .default([]),
    model: text("model").notNull(),
    // What the call cost: { usd, inputTokens, outputTokens }.
    spend: jsonb("spend").$type<{ usd: number; inputTokens: number; outputTokens: number }>(),
    // "hypothesis" until the check on the traces supports the cause.
    tier: text("tier").notNull().default("hypothesis"),
    // What the check found, once it ran: answered and yes, with the issue and without it.
    checkCounts: jsonb("check_counts").$type<Record<string, number> | null>(),
    judgedAt: timestamp("judged_at", { withTimezone: true }).notNull(),
    // Who wrote it: "judge" (one model call) or "agent" (a Project Agent investigation, `sessionIssueModel`).
    source: text("source").notNull().default("judge"),
    // The agent's investigation thread, for an agent finding.
    threadId: uuid("thread_id"),
    // The group the agent named, and the fixed map's group of the issue when it was found: a
    // finding where they differ is a disagreement for review and never moves the row.
    agentGroup: text("agent_group"),
    fixedGroup: text("fixed_group"),
    // The Agent health issue (`trace_signals.id`) a finding is about; null for a session issue.
    signalId: uuid("signal_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("session_issue_findings_source_check", sql`${t.source} in ('judge', 'agent')`),
    uniqueIndex("session_issue_findings_project_issue_idx").on(
      t.projectId,
      t.issueKind,
      t.subjectKey,
    ),
    check(
      "session_issue_findings_verdict_check",
      sql`${t.verdict} in ('real', 'normal', 'unclear')`,
    ),
    check("session_issue_findings_tier_check", sql`${t.tier} in ('hypothesis', 'supported')`),
  ],
);

/**
 * Each model call the judge reserved or made, for the organization's one daily budget: a call
 * reserves its worst case before it is sent, then holds what it cost. Ids and amounts only.
 */
export const sessionIssueJudgeCalls = pgTable(
  "session_issue_judge_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // "judge" (one issue's reading), "check" (a question about one session) or "investigate"
    // (one Project Agent investigation, its run budget reserved).
    purpose: text("purpose").notNull().default("judge"),
    issueKind: text("issue_kind").notNull(),
    subjectKey: text("subject_key").notNull(),
    model: text("model").notNull(),
    usd: numeric("usd", { precision: 12, scale: 6 }).notNull(),
    // "reserved" while the call runs, then "spent" or "failed" (a failed call keeps its reservation).
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("session_issue_judge_calls_project_created_idx").on(t.projectId, t.createdAt),
    check(
      "session_issue_judge_calls_purpose_check",
      sql`${t.purpose} in ('judge', 'check', 'investigate')`,
    ),
    check(
      "session_issue_judge_calls_status_check",
      sql`${t.status} in ('reserved', 'spent', 'failed')`,
    ),
  ],
);

/**
 * One Project Agent investigation of a stored issue (`sessionIssueModel`): the issue, the facts
 * it was opened on, its thread, and how it ended: `open` while the thread runs, `recorded` once
 * `record_issue_finding` stored a finding, `unclear` when the run ended without one. Ids only.
 */
export const sessionIssueInvestigations = pgTable(
  "session_issue_investigations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // The finding's key: a session issue's kind and subject, or `agent_health` and `kind:subject`.
    issueKind: text("issue_kind").notNull(),
    subjectKey: text("subject_key").notNull(),
    signalId: uuid("signal_id"),
    factsHash: text("facts_hash").notNull(),
    // Where the issue came in the run's order: 0 to look at or no cause, 1 Agent health with no
    // fix, 2 a cause and no fix, 3 the rest.
    rank: integer("rank").notNull(),
    fixedGroup: text("fixed_group"),
    threadId: uuid("thread_id"),
    // The daily budget's reservation for this run (`session_issue_judge_calls`).
    reservationId: uuid("reservation_id"),
    status: text("status").notNull().default("open"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("session_issue_investigations_thread_idx").on(t.threadId),
    index("session_issue_investigations_project_idx").on(t.projectId, t.createdAt),
    // One open investigation an issue: a second run at once does not open it again.
    uniqueIndex("session_issue_investigations_open_idx")
      .on(t.projectId, t.issueKind, t.subjectKey)
      .where(sql`${t.status} = 'open'`),
    check(
      "session_issue_investigations_status_check",
      sql`${t.status} in ('open', 'recorded', 'unclear')`,
    ),
  ],
);

/**
 * One sweep of the Project Agent over a sample of runs (`sessionIssueModel`, projects that allow
 * content): its thread, open while it runs, `done` once it ended. Ids only.
 */
export const sessionIssueSweeps = pgTable(
  "session_issue_sweeps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id"),
    reservationId: uuid("reservation_id"),
    status: text("status").notNull().default("open"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("session_issue_sweeps_thread_idx").on(t.threadId),
    index("session_issue_sweeps_project_idx").on(t.projectId, t.createdAt),
    // One open sweep a project: a second run at once opens none.
    uniqueIndex("session_issue_sweeps_open_idx").on(t.projectId).where(sql`${t.status} = 'open'`),
    check("session_issue_sweeps_status_check", sql`${t.status} in ('open', 'done')`),
  ],
);

/**
 * A new issue the agent proposed in a sweep (`propose_session_issue`): its title, one problem
 * sentence and one yes or no question, in the agent's own words, with its example sessions.
 * `pending` until code asks the question over the runs; then `stored` (a `trace_session_issues`
 * row of kind `agent_found`, subject this id), or `rejected` with its counts (not proposed again
 * for 7 days). `dropped`: an example session is not one of the project's runs.
 *
 * PRIVACY: written only for projects that allow content. The agent's words and ids only.
 */
export const sessionIssueProposals = pgTable(
  "session_issue_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    sweepId: uuid("sweep_id").references(() => sessionIssueSweeps.id, { onDelete: "set null" }),
    threadId: uuid("thread_id"),
    title: text("title").notNull(),
    problem: text("problem").notNull(),
    question: text("question").notNull(),
    // The normalized question's hash: the same question is not proposed again within 7 days.
    questionHash: text("question_hash").notNull(),
    groupName: text("group_name").notNull(),
    exampleSessionIds: text("example_session_ids").array().notNull().default([]),
    status: text("status").notNull().default("pending"),
    // What asking the question over the runs found: runs answered, and the sessions it is true of.
    asked: integer("asked"),
    yesSessionIds: text("yes_session_ids").array(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [
    index("session_issue_proposals_project_idx").on(t.projectId, t.status, t.createdAt),
    index("session_issue_proposals_question_idx").on(t.projectId, t.questionHash),
    // A sweep's end reads its pending proposals.
    index("session_issue_proposals_sweep_idx").on(t.sweepId),
    check(
      "session_issue_proposals_status_check",
      sql`${t.status} in ('pending', 'stored', 'rejected', 'dropped')`,
    ),
  ],
);

export type SessionIssueProposalRow = typeof sessionIssueProposals.$inferSelect;
export type SessionIssueInvestigationRow = typeof sessionIssueInvestigations.$inferSelect;
export type SessionIssueFindingRow = typeof sessionIssueFindings.$inferSelect;

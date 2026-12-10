import { sql } from "drizzle-orm";
import {
  check,
  index,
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
 * new finding for the same issue replaces the old one. Written only with `sessionIssueJudge` on.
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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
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
    // "judge" (one issue's reading) or "check" (a question about one session).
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
    check("session_issue_judge_calls_purpose_check", sql`${t.purpose} in ('judge', 'check')`),
    check(
      "session_issue_judge_calls_status_check",
      sql`${t.status} in ('reserved', 'spent', 'failed')`,
    ),
  ],
);

export type SessionIssueFindingRow = typeof sessionIssueFindings.$inferSelect;

import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { prompts, promptVersions } from "@/lib/catalog/agent-config/schema";
import { projects } from "@/lib/platform/projects/schema";
import type { EvalScorer } from "@/lib/views/evals/domain/eval";
import type { DecisionCode, DecisionNumbers, DecisionOutcome } from "./decide";
import type { KeptSides } from "./track";
import type {
  ArmName,
  CandidateKind,
  CaseResult,
  EvaluationRef,
  EvaluatorKind,
  HarnessMethodId,
  MethodProgress,
  Playbook,
  StandInFacts,
  StoredSplit,
  StoredVersion,
  VariantScore,
} from "./types";

/**
 * The Harness optimizer's tables (ADR-0039, the `harness` switch). A run learns from a project's
 * traces for one part of the agent, keeps at most one candidate, and scores it beside the baseline on the same
 * test cases.
 */

/**
 * One run, which trains the part that a person chose: the prompt or the playbook. The other part stays
 * as it was when the run started, and both arms have it. `base_version_id` and `base_text` are the
 * version of the Catalog prompt that was live then, and `base_playbook` the live playbook: they do
 * not change when the live ones do. A project whose prompt lives only in its code has a
 * run without one: the four prompt columns are null, and `base_text` is the system prompt that its
 * traces share, when they share one.
 *
 * `status`: `queued` → `training` → `scoring` → `completed`; `refused` (it could not start: no
 * evaluator, too few cases, no budget) and `failed` are ends too. `outcome_code` and
 * `outcome_message` say why.
 *
 * `kind` = `measurement`: it trains nothing. It scores the versions of `harness_measurements`, and the
 * two parts are the live ones at its start.
 */
export const harnessRuns = pgTable(
  "harness_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull(),
    kind: text("kind").$type<"training" | "measurement">().notNull().default("training"),
    promptId: uuid("prompt_id").references(() => prompts.id, { onDelete: "cascade" }),
    promptName: text("prompt_name"),
    baseVersionId: uuid("base_version_id").references(() => promptVersions.id, {
      onDelete: "cascade",
    }),
    baseVersion: integer("base_version"),
    /** Empty until a run without a Catalog prompt read its traces, and when they share no prompt. */
    baseText: text("base_text").notNull(),
    /** The live playbook when the run started, and its version. Null: there was none. */
    basePlaybook: jsonb("base_playbook").$type<Playbook>(),
    basePlaybookVersion: integer("base_playbook_version"),
    /** What a person chose to improve. Null on an older run: `partOfRun` reads it from the method. */
    part: text("part").$type<CandidateKind>(),
    /** The one method of the part. An older run can have two, or none when it did not start. */
    methods: text("methods").array().$type<HarnessMethodId[]>().notNull(),
    /** Decides the split and each random choice of a method. */
    seed: text("seed").notNull(),
    status: text("status").notNull().default("queued"),
    outcomeCode: text("outcome_code"),
    outcomeMessage: text("outcome_message"),
    /** The eval that a person named; null: the one that covers the prompt. */
    askedEval: text("asked_eval"),
    evaluator: text("evaluator").$type<EvaluatorKind>(),
    /** What the evaluator runs. No foreign key: the evals module owns its tables. */
    evalId: uuid("eval_id"),
    /** The eval dataset with the frozen cases; null when the project keeps no text to freeze. */
    datasetId: uuid("dataset_id"),
    /** False: the traces have no system prompt, so no prompt was trained or scored. Null: not read. */
    promptRecorded: boolean("prompt_recorded"),
    /** What a reader of the results must know: why this evaluator ran, for example. */
    notes: text("notes").array().notNull().default([]),
    /** An earlier run whose split this one uses. */
    splitFrom: uuid("split_from"),
    split: jsonb("split").$type<StoredSplit>(),
    /** Where the training of each method is, with the method's own state. */
    progress: jsonb("progress")
      .$type<Partial<Record<HarnessMethodId, MethodProgress>>>()
      .notNull()
      .default({}),
    /** The model calls of the training, with what is held for a call in progress. */
    spendUsd: doublePrecision("spend_usd").notNull().default(0),
    lastSpendAt: timestamp("last_spend_at", { withTimezone: true }),
    startedBy: text("started_by").notNull(),
    /**
     * The approved eval rules of the project when the run started, which score it when no eval does.
     * Null: the project had too few of them, so the default judge scores.
     */
    rules: jsonb("rules").$type<EvalScorer[]>(),
    /** When the edition got the cost of the ended run (`HarnessTrainingPort`). Null: not yet. */
    costReportedAt: timestamp("cost_reported_at", { withTimezone: true }),
    /** Set while one job works on the run. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("harness_runs_project_created_idx").on(t.projectId, t.createdAt),
    index("harness_runs_open_idx")
      .on(t.createdAt)
      .where(sql`${t.status} in ('queued', 'training', 'scoring')`),
    check(
      "harness_runs_status_check",
      sql`${t.status} in ('queued', 'training', 'scoring', 'completed', 'refused', 'failed')`,
    ),
    check("harness_runs_kind_check", sql`${t.kind} in ('training', 'measurement')`),
    check("harness_runs_part_check", sql`${t.part} in ('prompt', 'playbook')`),
    check(
      "harness_runs_base_playbook_check",
      sql`(${t.basePlaybook} is null) = (${t.basePlaybookVersion} is null)`,
    ),
    check(
      "harness_runs_prompt_check",
      sql`num_nulls(${t.promptId}, ${t.promptName}, ${t.baseVersionId}, ${t.baseVersion}) in (0, 4)`,
    ),
  ],
);

/**
 * What the method of a run learned. `prompt`: an unpublished `prompt_versions` row (`source =
 * 'proposal'`), or only the text (`prompt_text`) when the Catalog has no such prompt. `playbook`: items with an id, a text and how often each one helped
 * or harmed.
 */
export const harnessCandidates = pgTable(
  "harness_candidates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => harnessRuns.id, { onDelete: "cascade" }),
    method: text("method").$type<HarnessMethodId>().notNull(),
    kind: text("kind").$type<CandidateKind>().notNull(),
    promptVersionId: uuid("prompt_version_id").references(() => promptVersions.id, {
      onDelete: "cascade",
    }),
    promptText: text("prompt_text"),
    playbook: jsonb("playbook").$type<Playbook>(),
    summary: text("summary").notNull().default(""),
    /** When Ratel last looked for a copy of the text in new traces, and the end of the last task that it read. */
    lookedAt: timestamp("looked_at", { withTimezone: true }),
    lookedUntil: timestamp("looked_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("harness_candidates_run_method_idx").on(t.runId, t.method),
    index("harness_candidates_project_idx").on(t.projectId, t.createdAt),
    check(
      "harness_candidates_kind_check",
      sql`case ${t.kind} when 'prompt' then num_nonnulls(${t.promptVersionId}, ${t.promptText}) = 1 and ${t.playbook} is null when 'playbook' then ${t.playbook} is not null and num_nonnulls(${t.promptVersionId}, ${t.promptText}) = 0 else false end`,
    ),
  ],
);

/** The columns of one scoring of a variant: a batch of the training, or an arm. */
const scoring = () => ({
  // "pending" | "completed" | "refused" | "failed"
  status: text("status").notNull().default("pending"),
  message: text("message"),
  evaluator: text("evaluator").$type<EvaluatorKind>().notNull(),
  /** What the evaluator started; null until it did. */
  ref: jsonb("ref").$type<EvaluationRef>(),
  cases: integer("cases").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

/**
 * The scorings that a method asked for while it trained. `key` names the cases and the variant, so
 * a step that runs again reads the score and pays nothing.
 */
export const harnessEvaluations = pgTable(
  "harness_evaluations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => harnessRuns.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    ...scoring(),
    /** `recorded`: the answer of the trace was scored, and no agent ran. */
    evaluator: text("evaluator").$type<EvaluatorKind | "recorded">().notNull(),
    score: jsonb("score").$type<VariantScore>(),
  },
  (t) => [
    uniqueIndex("harness_evaluations_run_key_idx").on(t.runId, t.key),
    check(
      "harness_evaluations_status_check",
      sql`${t.status} in ('pending', 'completed', 'refused', 'failed')`,
    ),
  ],
);

/**
 * One result for each arm of a run, on the same test cases: `baseline`, and `prompt` (the prompt
 * candidate) or `playbook` (the baseline with the playbook). The test looks at its result after 20, 40
 * and 60 cases and stops when it is clear: `cases` is how many it asked for. A rate, a cost or a latency that nothing measured is null, never 0.
 */
export const harnessArmResults = pgTable(
  "harness_arm_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => harnessRuns.id, { onDelete: "cascade" }),
    arm: text("arm").$type<ArmName>().notNull(),
    promptCandidateId: uuid("prompt_candidate_id").references(() => harnessCandidates.id, {
      onDelete: "cascade",
    }),
    playbookCandidateId: uuid("playbook_candidate_id").references(() => harnessCandidates.id, {
      onDelete: "cascade",
    }),
    ...scoring(),
    passed: integer("passed"),
    failed: integer("failed"),
    /** The cases with no valid trial: they are not in the rate. */
    invalid: integer("invalid"),
    passRate: doublePrecision("pass_rate"),
    /** Each case, so the arms compare case by case. Null: the arm did not complete. */
    caseResults: jsonb("case_results").$type<CaseResult[]>(),
    /** The mean of the trials that reported it. */
    costUsd: doublePrecision("cost_usd"),
    latencyMs: doublePrecision("latency_ms"),
    /** The mean tokens of one answer. Null: the evaluator does not know them, as a sandbox. */
    inputTokens: doublePrecision("input_tokens"),
    outputTokens: doublePrecision("output_tokens"),
    /**
     * How much more one answer of the candidate costs than one of the baseline: 0.1 is 10% more
     * (`cost-change.ts`). Null on the baseline, and when it is not known.
     */
    costChange: doublePrecision("cost_change"),
    /** The model, the fidelity and the made-up answers of the stand-in agent; null for a sandbox. */
    standIn: jsonb("stand_in").$type<StandInFacts>(),
    /**
     * The evaluator, its scorers, the agent and the text of the variant in one hash: a measurement uses
     * a score again only with the same key. Null: an older arm, whose scores are never used again.
     */
    scoreKey: text("score_key"),
  },
  (t) => [
    uniqueIndex("harness_arm_results_run_arm_idx").on(t.runId, t.arm),
    check(
      "harness_arm_results_arm_check",
      sql`case ${t.arm} when 'baseline' then ${t.promptCandidateId} is null and ${t.playbookCandidateId} is null when 'prompt' then ${t.promptCandidateId} is not null and ${t.playbookCandidateId} is null when 'playbook' then ${t.promptCandidateId} is null and ${t.playbookCandidateId} is not null else false end`,
    ),
    check(
      "harness_arm_results_status_check",
      sql`${t.status} in ('pending', 'completed', 'refused', 'failed')`,
    ),
  ],
);

/**
 * What each part adds to the overall score: the four versions of the agent, from the prompt before
 * Harness with no playbook to both new parts, on the same test cases. The run of kind
 * `measurement` has its cases, its evaluator and its state.
 */
export const harnessMeasurements = pgTable(
  "harness_measurements",
  {
    runId: uuid("run_id")
      .primaryKey()
      .references(() => harnessRuns.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    promptCandidateId: uuid("prompt_candidate_id")
      .notNull()
      .references(() => harnessCandidates.id, { onDelete: "cascade" }),
    playbookCandidateId: uuid("playbook_candidate_id")
      .notNull()
      .references(() => harnessCandidates.id, { onDelete: "cascade" }),
    /** The prompt from before Harness. */
    originalText: text("original_text").notNull(),
    /** Empty until the scoring starts. */
    versions: jsonb("versions").$type<StoredVersion[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("harness_measurements_project_idx").on(t.projectId, t.createdAt)],
);

/**
 * How far the finished rounds of a part have read: the end of the newest task that one of them read.
 * The next round of the part reads only later tasks. `prompt_id` is null for the playbook, and for a
 * prompt that is not in the Catalog.
 */
export const harnessReadPoints = pgTable(
  "harness_read_points",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    part: text("part").$type<CandidateKind>().notNull(),
    promptId: uuid("prompt_id").references(() => prompts.id, { onDelete: "cascade" }),
    readUntil: timestamp("read_until", { withTimezone: true }).notNull(),
    /** The last round that finished. */
    runId: uuid("run_id")
      .notNull()
      .references(() => harnessRuns.id, { onDelete: "cascade" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("harness_read_points_part_key").on(t.projectId, t.part, t.promptId).nullsNotDistinct(),
    check("harness_read_points_part_check", sql`${t.part} in ('prompt', 'playbook')`),
  ],
);

/**
 * The hard cases of a part: test cases that failed until `version`, the version that a person
 * accepted, repaired them. A new candidate must still pass them. The text is not here: it is the
 * frozen row `eval_case_id` of `dataset_id`, which exists only when the project keeps captured text.
 */
export const harnessHardCases = pgTable(
  "harness_hard_cases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    part: text("part").$type<CandidateKind>().notNull(),
    promptId: uuid("prompt_id").references(() => prompts.id, { onDelete: "cascade" }),
    /** The live version of the part that passes the case. */
    version: integer("version").notNull(),
    /** The turn. No foreign key: the case stays when its trace is deleted. */
    caseId: uuid("case_id").notNull(),
    sessionId: text("session_id").notNull(),
    failed: boolean("failed").notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
    /** No foreign keys: the evals module owns its tables. */
    datasetId: uuid("dataset_id").notNull(),
    evalCaseId: uuid("eval_case_id").notNull(),
    /** The run whose candidate became the version. */
    runId: uuid("run_id")
      .notNull()
      .references(() => harnessRuns.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("harness_hard_cases_part_case_key")
      .on(t.projectId, t.part, t.promptId, t.caseId)
      .nullsNotDistinct(),
    check("harness_hard_cases_part_check", sql`${t.part} in ('prompt', 'playbook')`),
  ],
);

/**
 * What a person approved, one row for each time that a candidate went live. A prompt is live while the
 * live `prompts` row has `version`. A project has one live playbook: the row with no
 * `endedAt`, which `GET /v1/agent-config` serves. `version` counts the playbooks of the project then.
 */
export const harnessShipments = pgTable(
  "harness_shipments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => harnessCandidates.id, { onDelete: "cascade" }),
    kind: text("kind").$type<CandidateKind>().notNull(),
    version: integer("version").notNull(),
    shippedBy: text("shipped_by").notNull(),
    shippedAt: timestamp("shipped_at", { withTimezone: true }).notNull().defaultNow(),
    /** When it stopped: another playbook took its place, or a person withdrew it. Null for a prompt. */
    endedAt: timestamp("replaced_at", { withTimezone: true }),
  },
  (t) => [
    index("harness_shipments_candidate_idx").on(t.candidateId, t.shippedAt),
    uniqueIndex("harness_shipments_playbook_version_idx")
      .on(t.projectId, t.version)
      .where(sql`${t.kind} = 'playbook'`),
    uniqueIndex("harness_shipments_live_playbook_idx")
      .on(t.projectId)
      .where(sql`${t.kind} = 'playbook' and ${t.endedAt} is null`),
    check("harness_shipments_kind_check", sql`${t.kind} in ('prompt', 'playbook')`),
  ],
);

/**
 * What a person lets Ratel improve by itself, and what it may cost in a calendar month. No row: both
 * parts are off, with the default limit.
 */
export const harnessSettings = pgTable(
  "harness_settings",
  {
    projectId: uuid("project_id")
      .primaryKey()
      .references(() => projects.id, { onDelete: "cascade" }),
    prompt: boolean("prompt").notNull().default(false),
    playbook: boolean("playbook").notNull().default(false),
    monthlyLimitUsd: doublePrecision("monthly_limit_usd").notNull(),
    /** Since when at least one part is on. Null: both are off. */
    onSince: timestamp("on_since", { withTimezone: true }),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("harness_settings_limit_check", sql`${t.monthlyLimitUsd} >= 0`)],
);

/**
 * The live tasks that Harness chose to score, each one with every approved eval rule. The scores are
 * in ClickHouse's `scores`, as those of any scorer.
 */
export const harnessLiveTasks = pgTable(
  "harness_live_tasks",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    traceId: text("trace_id").notNull(),
    /** The UTC day that it counts in. */
    day: date("day").notNull(),
    chosenAt: timestamp("chosen_at", { withTimezone: true }).notNull(),
    /** The rounds of calls that failed. */
    attempts: integer("attempts").notNull().default(0),
    /** Set while one tick scores it. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    /** Each rule has its score, or cannot give one. */
    doneAt: timestamp("done_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.traceId] }),
    index("harness_live_tasks_day_idx").on(t.projectId, t.day),
    index("harness_live_tasks_open_idx")
      .on(t.projectId, t.chosenAt)
      .where(sql`${t.doneAt} is null`),
  ],
);

/** What the live scoring of Harness cost on a UTC day, with what is held for a call in progress. */
export const harnessLiveSpend = pgTable(
  "harness_live_spend",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    usd: doublePrecision("usd").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.day] })],
);

/**
 * What Ratel decided on a UTC day for a project with a part that is on: one row for each day, with
 * its numbers and its reason in words (`watch.ts`).
 */
export const harnessDecisions = pgTable(
  "harness_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    outcome: text("outcome").$type<DecisionOutcome>().notNull(),
    code: text("code").$type<DecisionCode>().notNull(),
    /** The part that the cause points at. Null: there is no cause to name. */
    part: text("part").$type<CandidateKind>(),
    /** The round that it started. */
    runId: uuid("run_id").references(() => harnessRuns.id, { onDelete: "set null" }),
    reason: text("reason").notNull(),
    numbers: jsonb("numbers").$type<DecisionNumbers>().notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("harness_decisions_day_idx").on(t.projectId, t.day),
    check(
      "harness_decisions_outcome_check",
      sql`${t.outcome} in ('normal', 'started', 'blocked', 'waited')`,
    ),
    check("harness_decisions_part_check", sql`${t.part} in ('prompt', 'playbook')`),
  ],
);

/**
 * Each time that a text of Harness was live in the agent: `shipped` by Ratel, `seen` in new traces after
 * a person copied it, or `marked` as live by a person. A part has one open row (no `ended_at`). It keeps
 * the comparison of live quality before and after, because the scores are deleted with their traces.
 */
export const harnessLiveTexts = pgTable(
  "harness_live_texts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => harnessCandidates.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => harnessRuns.id, { onDelete: "cascade" }),
    kind: text("kind").$type<CandidateKind>().notNull(),
    promptId: uuid("prompt_id").references(() => prompts.id, { onDelete: "cascade" }),
    how: text("how").$type<LiveHow>().notNull(),
    /** Whether the traces have the text as it is, or with small edits. Null: nobody compared it. */
    match: text("match").$type<"exact" | "close">(),
    /** The live version of the prompt, or the number of the playbook. Null: a prompt that Ratel does not publish. */
    version: integer("version"),
    /** The text that is really live, when a person edited the copy of a prompt. */
    editedText: text("edited_text"),
    liveAt: timestamp("live_at", { withTimezone: true }).notNull(),
    liveBy: text("live_by"),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedHow: text("ended_how").$type<"replaced" | "gone" | "taken_back">(),
    /** The live quality after it, against the days before. Null: not known yet. */
    verdict: text("verdict").$type<"better" | "no_change" | "worse" | "not_enough_data">(),
    sides: jsonb("sides").$type<KeptSides>(),
    /** When the comparison ended. Null: it goes on. */
    comparedAt: timestamp("compared_at", { withTimezone: true }),
  },
  (t) => [
    index("harness_live_texts_project_idx").on(t.projectId, t.liveAt),
    index("harness_live_texts_candidate_idx").on(t.candidateId, t.liveAt),
    uniqueIndex("harness_live_texts_open_idx")
      .on(t.projectId, t.kind, sql`coalesce(${t.promptId}, '00000000-0000-0000-0000-000000000000')`)
      .where(sql`${t.endedAt} is null`),
    check("harness_live_texts_kind_check", sql`${t.kind} in ('prompt', 'playbook')`),
    check("harness_live_texts_how_check", sql`${t.how} in ('shipped', 'seen', 'marked')`),
    check("harness_live_texts_ended_check", sql`(${t.endedAt} is null) = (${t.endedHow} is null)`),
    check(
      "harness_live_texts_verdict_check",
      sql`${t.verdict} in ('better', 'no_change', 'worse', 'not_enough_data')`,
    ),
  ],
);

export type LiveHow = "shipped" | "seen" | "marked";
export type HarnessLiveTextRow = typeof harnessLiveTexts.$inferSelect;
export type HarnessDecisionRow = typeof harnessDecisions.$inferSelect;
export type HarnessShipmentRow = typeof harnessShipments.$inferSelect;
export type HarnessRunRow = typeof harnessRuns.$inferSelect;
export type NewHarnessRunRow = typeof harnessRuns.$inferInsert;
export type HarnessCandidateRow = typeof harnessCandidates.$inferSelect;
export type HarnessEvaluationRow = typeof harnessEvaluations.$inferSelect;
export type HarnessMeasurementRow = typeof harnessMeasurements.$inferSelect;
export type HarnessArmResultRow = typeof harnessArmResults.$inferSelect;

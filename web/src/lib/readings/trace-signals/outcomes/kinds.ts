/**
 * Sentiment analysis (Agent health), the rule layer's closed vocabulary: what
 * `trace_turn_outcomes` and `trace_session_outcomes` hold besides ids, counts
 * and times. Everything here is read from the trace alone, no model.
 */

/**
 * The version of the rules (the cause patterns, the streak and search-run
 * readings). Stored on every row; raise it when a rule changes what it would
 * write: the next reading rewrites its window and drops older rows elsewhere
 * (`run-queries.ts`), so no page shows an older meaning.
 *   4  the silent causes (`endings/`): a turn whose spans end OK can fail
 *   5  a "not found"
 *      for a record an earlier call gave is a `tool_fault`; an apology for a
 *      failed call does not correct the turn before it
 *   6  a run's close is read by when its calls end: an answer there beats a missing sign, a run
 *      that does not say how it ended is not failed, and neither is one the session went on from
 */
export const OUTCOME_RULE_VERSION = 6;

/** Why a call failed, sorted from its error message (`error-cause.ts`). */
export const OUTCOME_CAUSES = [
  "bad_arguments",
  "wrong_reference",
  "tool_fault",
  "not_allowed",
  "other",
] as const;

export type OutcomeCause = (typeof OUTCOME_CAUSES)[number];

/** Who decided a cause: the pattern table, or a model asked because the rules left it open. */
export type OutcomeCauseSource = "rule" | "model";

/** What followed a failure streak inside its turn (`followed.ts`), best first. */
export const FAILURE_FOLLOWED = [
  "fixed_next_try",
  "fixed_after_detour",
  "switched_tool",
  "nothing_followed",
] as const;

export type FailureFollowed = (typeof FAILURE_FOLLOWED)[number];

/**
 * One failure streak as a turn row keeps it (`trace_turn_outcomes.failures`):
 * consecutive failed calls of one tool. Ids, counts and closed values only.
 */
export interface StoredFailureStreak {
  /** The tool that failed, as a node id (a skill as `skill:<id>`). */
  tool: string;
  /** 1-based ordinal, in the turn, of the streak's first failed call. */
  ordinal: number;
  /** Failed calls in the streak. */
  errors: number;
  /** The streak's most common cause, the earlier one on a tie; null when no error message could be read. */
  cause: OutcomeCause | null;
  followed: FailureFollowed;
  /** A later call in the turn succeeded. */
  recovered: boolean;
}

/**
 * The version of the model layer's questions (`questions.ts`): their wording,
 * their answers and how the answers are read into a row. Stored on a row as
 * `model_version` when a question about its turn was answered.
 */
export const OUTCOME_QUESTION_VERSION = 1;

/**
 * How the person's next message takes a turn (`trace_turn_outcomes.satisfaction`).
 * `neutral` is a plain new request: it says nothing about the turn before it.
 * `unknown` is a question the model was asked and did not decide.
 */
export const SATISFACTIONS = ["satisfied", "neutral", "unsatisfied", "unknown"] as const;

export type Satisfaction = (typeof SATISFACTIONS)[number];

/** What the person does in their next message (`trace_turn_outcomes.reaction`), one choice. */
export const REACTIONS = [
  "satisfied",
  "corrects",
  "repeats",
  "gives_up",
  "asks_human",
  "takes_over",
  "new_request",
] as const;

export type Reaction = (typeof REACTIONS)[number];

/** Reactions that say the turn before them did not give the person what they wanted. */
export const NEGATIVE_REACTIONS: readonly Reaction[] = [
  "corrects",
  "repeats",
  "gives_up",
  "asks_human",
  "takes_over",
];

/**
 * Why a turn went wrong when the rules leave it open: no failed call explains
 * it, so a model is asked (`cause_source = 'model'`). `correct_refusal` is the
 * one that is not the agent's fault.
 */
export const MODEL_CAUSES = [
  "misread_request",
  "ignored_instruction",
  "missing_capability",
  "incomplete",
  "false_success",
  "over_asking",
  "unhelpful_answer",
  "correct_refusal",
  "unclear_request",
] as const;

export type ModelCause = (typeof MODEL_CAUSES)[number];

/**
 * Silent failures: causes the fusion reads from the trace alone (`fusion.ts`),
 * with `sessionIssues` on. The spans end OK, and the person got no whole
 * answer or the work did not happen. Each has one reader in `endings/`, and a
 * turn carries at most one (`FusionTurnFacts.ending`):
 *   no_answer               the run ended without an answer: its last model call was cut off
 *   answer_cut              the run's last model call stopped at its output limit: the answer is cut
 *   hidden_error            a call reported OK and its result holds an error
 *   tool_pending            the run stopped with a tool call asked for and never run
 *   claimed_without_action  the answer says an action was done, and no call did it
 *   looped_out              the run ended at a step cap, going round the same calls
 *   time_limit_cut          the run was stopped by a time limit before it answered
 *   empty_answer            the run ended on a final answer with no text
 *   could_not_do            the answer opens by saying the agent cannot do it, and gives nothing else.
 *                           A doubt only: nothing checks yet whether that is true
 *   abandoned               the task ended on the agent's question, which the person never answered
 */
export const FUSION_CAUSES = [
  "no_answer",
  "answer_cut",
  "hidden_error",
  "tool_pending",
  "claimed_without_action",
  "looped_out",
  "time_limit_cut",
  "empty_answer",
  "could_not_do",
  "abandoned",
] as const;

export type FusionCause = (typeof FUSION_CAUSES)[number];

/**
 * Why a turn may have failed or may have answered rightly
 * (`trace_turn_outcomes.doubt`). It fails no turn: a task that ends on one is
 * `unknown`. Stored, so a later reading of the session that starts after the
 * turn still knows. A silent cause whose sign was there without the proof, or:
 *   failed_call  a call failed among calls that worked, and the agent still answered
 *   no_data      the answer only says something was not found, seen or reached
 *   limited      the answer says a rule, a condition or a missing detail stops the agent
 */
export type TurnDoubt = FusionCause | "failed_call" | "no_data" | "limited";

/** Every value `trace_turn_outcomes.cause` holds. */
export type TurnCause = OutcomeCause | ModelCause | FusionCause;

/**
 * What a turn came to (`trace_turn_outcomes.result`), decided in code from
 * the rule facts and, where they exist, the model's answers (`fusion.ts`).
 * `refused` is a correct refusal: the agent was right not to do it, so it
 * never counts against the agent.
 */
export const TURN_RESULTS = ["completed", "completed_wrong", "failed", "refused"] as const;

export type TurnResult = (typeof TURN_RESULTS)[number];

/** What a session came to for the person (`trace_session_outcomes.outcome`). */
export const SESSION_OUTCOMES = [
  "resolved_clean",
  "resolved_after_friction",
  "gave_up",
  "blocked",
  "escalated",
] as const;

export type SessionOutcome = (typeof SESSION_OUTCOMES)[number];

/**
 * The outcomes the trace alone can support, when no user text was read
 * (`outcome_source = 'rule'`): whether the last request was left open, and
 * whether anything failed on the way. `escalated` needs the person's words.
 */
export const RULE_SESSION_OUTCOMES: readonly SessionOutcome[] = [
  "resolved_clean",
  "resolved_after_friction",
  "gave_up",
  "blocked",
];

/**
 * What a result or an outcome was decided from: `rule` is the trace alone,
 * `model` means a model's answer about the person's text was part of it.
 */
export type FusionSource = "rule" | "model";

/** Causes that mean the agent could not do it at all: no access, no tool for it, or a rule that forbids it. */
export const BLOCKING_CAUSES: readonly TurnCause[] = [
  "not_allowed",
  "missing_capability",
  "correct_refusal",
];

/**
 * TASKS. A session holds one or more tasks: a goal and the work after it
 * (`tasks.ts`). The goal comes from the first source the project sends: the
 * person's request, the agent's own tool search, or nothing.
 */
export const GOAL_SOURCES = ["request", "search", "none"] as const;

export type GoalSource = (typeof GOAL_SOURCES)[number];

/**
 * How much a task's result could be read from (`trace_task_outcomes.tier`).
 * Rates of different tiers are shown apart, never averaged together.
 *   t0  no goal: the trace alone
 *   t1  the agent's own search as the goal, and the trace
 *   tr  as t0 or t1, and how the person took the work inferred from the
 *       agent's replies (`reply-reading.ts`)
 *   t2  the person's request, and the trace
 *   t3  the person's request, the trace and their next message
 */
export const TASK_TIERS = ["t0", "t1", "tr", "t2", "t3"] as const;

export type TaskTier = (typeof TASK_TIERS)[number];

/**
 * What a task came to (`trace_task_outcomes.result`), decided in code.
 * `unknown` is "can't tell": there was nothing to judge by, or the model was
 * unsure. A task whose calls all worked but whose goal nobody checked is
 * `completed` with `checked = false`, and the page shows it apart.
 */
export const TASK_RESULTS = [
  "completed",
  "completed_after_friction",
  "not_completed",
  "unknown",
] as const;

export type TaskResult = (typeof TASK_RESULTS)[number];

/**
 * Why a task was not completed (`trace_task_outcomes.reason`), the first that
 * applies:
 *   escalated       the person asked for a human
 *   gave_up         the person gave up
 *   took_over       the person said they would do it themselves
 *   refused         the agent refused, rightly: not held against it
 *   failed_call     the task ended on a failed call (`cause` says why)
 *   no_tool         the agent searched, and no tool it was offered fits (`search-fit.ts`)
 *   wrong_action    the work ran and was the wrong thing (`cause` says why when a model named it)
 *   did_part        only part of the goal was done
 *   goal_missed     the calls worked, and the model says they did not achieve the goal
 *   unsatisfied     the person was not satisfied, with no other reason
 *   <silent cause>  the task's last turn failed silently: one reason per
 *                   `FUSION_CAUSES` value, of the same name (`tasks.ts`)
 */
export const TASK_REASONS = [
  "escalated",
  "gave_up",
  "took_over",
  "refused",
  "failed_call",
  "no_tool",
  "wrong_action",
  "did_part",
  "goal_missed",
  "unsatisfied",
  ...FUSION_CAUSES,
] as const;

/** Whether a stored value is a silent cause (`FUSION_CAUSES`). */
export const isFusionCause = (value: string | null | undefined): value is FusionCause =>
  (FUSION_CAUSES as readonly string[]).includes(value ?? "");

export type TaskReason = (typeof TASK_REASONS)[number];

/**
 * What got in the way of a task that was still completed
 * (`trace_task_outcomes.reason` of a `completed_after_friction` task), the
 * first that applies:
 *   corrected       the person corrected the agent, or the work was wrong on the way
 *   repeated        the person had to ask again
 *   recovered_call  a call failed and a later one worked
 */
export const FRICTION_REASONS = ["corrected", "repeated", "recovered_call"] as const;

export type FrictionReason = (typeof FRICTION_REASONS)[number];

/**
 * The version of the task rules (segmentation and fusion): stored on every task row.
 *   5  a task's reason can be a silent cause (`FUSION_CAUSES`)
 *   6  a task stores its cost, tokens and whether every call was priced
 *   7  a retry, a repeat, an objection and a pause stay in the task before them
 *      (`follow-ups.ts`), and a session that ends on searches alone, or on a
 *      reply that only says something was not found, is `unknown`
 *   8  a task that ends on a run that does not say how it ended, or that the session went on
 *      from at once, is `unknown`; so is one that ends on a claim no call matches, on a hidden
 *      error, or on a question asked after the work (`OUTCOME_RULE_VERSION` 6)
 */
export const TASK_RULE_VERSION = 8;

/**
 * What the agent's next reply shows about the message it answers, where the
 * person's own words were not read (`reply-reading.ts`, `trace_turn_outcomes.reply_reaction`).
 */
export const REPLY_REACTIONS = [
  "satisfied",
  "corrects",
  "repeats",
  "asks_human",
  "new_request",
] as const;

export type ReplyReaction = (typeof REPLY_REACTIONS)[number];

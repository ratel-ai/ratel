import {
  type FrictionReason,
  FUSION_CAUSES,
  type FusionSource,
  MODEL_CAUSES,
  OUTCOME_CAUSES,
  REACTIONS,
  type Reaction,
  type Satisfaction,
  SESSION_OUTCOMES,
  type SessionOutcome,
  type TaskReason,
  type TurnCause,
} from "@/lib/readings/trace-signals/outcomes/kinds";
import type { TaskFilter } from "@/lib/views/traces/sentiment/page-paths";

/**
 * How the Sentiment analysis page words the stored outcome values: a label, a
 * meaning and, for a cause, who fixes it. The values themselves are the
 * shared list's (`kinds.ts`), the one the rule layer, the model layer and the
 * fusion write from, so the page never reads a name nothing writes. Every
 * table here is keyed by a shared type: a value added to `kinds.ts` without
 * its words here fails the build.
 *
 * Two causes are the page's own, read from a row and never stored: a failed
 * call whose message was not kept, and a turn the person was not satisfied
 * with although no call failed and no cause was read.
 */

/** Causes the page derives from a row. */
export const PAGE_CAUSES = ["no_failure", "unread"] as const;

export type PageCause = (typeof PAGE_CAUSES)[number];

/** Why a request went wrong, as a row of the page names it: every stored cause, then the page's own. */
export type RootCause = TurnCause | PageCause;

export const ROOT_CAUSES: readonly RootCause[] = [
  ...OUTCOME_CAUSES,
  ...MODEL_CAUSES,
  ...FUSION_CAUSES,
  ...PAGE_CAUSES,
];

/**
 * Whose dissatisfaction a cause is, as What drives dissatisfaction groups it:
 *   agent   the agent got it wrong (a misread request, an ignored instruction,
 *           unfinished work, a false "done", bad arguments, a record that does
 *           not exist): the agent needs to be improved;
 *   system  the agent was fine but what it runs on was not (a tool that
 *           failed, or hid an error in an OK result, access refused, no tool
 *           for the job, a request it says it cannot do, a run cut off before the model answered);
 *   other   everything else: an error nothing could read, a request too
 *           unclear to act on, a correct refusal, and no cause found.
 */
export const DISSATISFACTION_GROUPS = ["agent", "system", "other"] as const;

export type DissatisfactionGroup = (typeof DISSATISFACTION_GROUPS)[number];

export const DISSATISFACTION_GROUP_OF: Record<RootCause, DissatisfactionGroup> = {
  bad_arguments: "agent",
  wrong_reference: "agent",
  misread_request: "agent",
  ignored_instruction: "agent",
  incomplete: "agent",
  false_success: "agent",
  over_asking: "agent",
  unhelpful_answer: "agent",
  tool_fault: "system",
  not_allowed: "system",
  missing_capability: "system",
  no_answer: "system",
  answer_cut: "system",
  hidden_error: "system",
  tool_pending: "system",
  time_limit_cut: "system",
  claimed_without_action: "agent",
  looped_out: "agent",
  empty_answer: "agent",
  could_not_do: "system",
  abandoned: "agent",
  other: "other",
  unread: "other",
  no_failure: "other",
  correct_refusal: "other",
  unclear_request: "other",
};

export const DISSATISFACTION_GROUP_LABEL: Record<DissatisfactionGroup, string> = {
  agent: "Agent",
  system: "System and operations",
  other: "Other",
};

export const DISSATISFACTION_GROUP_MEANING: Record<DissatisfactionGroup, string> = {
  agent:
    "The agent got it wrong: it misread the request, ignored an instruction, left work unfinished or said it was done when it was not. Improve the agent.",
  system:
    "The agent was fine, but what it runs on was not: a tool failed, access was refused, or no tool it was offered fits.",
  other:
    "Everything else: an error nothing could read, a request too unclear to act on, a correct refusal, and turns where no cause was found.",
};

/** The group of a problem's cause; a problem with no cause found is Other. */
export const dissatisfactionGroupOf = (cause: RootCause | null): DissatisfactionGroup =>
  cause ? DISSATISFACTION_GROUP_OF[cause] : "other";

/** Who can fix a cause. */
export const CAUSE_OWNERS = [
  "prompt",
  "tool_owner",
  "integration_setup",
  "roadmap",
  "nobody",
] as const;

export type CauseOwner = (typeof CAUSE_OWNERS)[number];

/**
 * Who fixes each cause. What the agent did wrong on its own (bad arguments, a
 * wrong reference, a misread request, an ignored instruction, work left
 * undone or called done, too many questions, an answer that did not help) is
 * the prompt's or the tool description's; a tool fault is the tool's; a
 * refused call is how the integration was set up, and so is a run cut off
 * before the model answered (a time limit, an abort); a request no tool covers
 * is the roadmap's. Nobody has anything to fix after a correct refusal or an
 * unclear request, and a message no pattern knows, or one that is gone, has
 * nobody to send it to yet.
 */
export const CAUSE_OWNER: Record<RootCause, CauseOwner> = {
  bad_arguments: "prompt",
  wrong_reference: "prompt",
  tool_fault: "tool_owner",
  not_allowed: "integration_setup",
  other: "nobody",
  misread_request: "prompt",
  ignored_instruction: "prompt",
  missing_capability: "roadmap",
  incomplete: "prompt",
  false_success: "prompt",
  over_asking: "prompt",
  unhelpful_answer: "prompt",
  no_answer: "integration_setup",
  answer_cut: "integration_setup",
  hidden_error: "tool_owner",
  tool_pending: "integration_setup",
  claimed_without_action: "prompt",
  looped_out: "prompt",
  time_limit_cut: "integration_setup",
  empty_answer: "prompt",
  could_not_do: "roadmap",
  abandoned: "prompt",
  correct_refusal: "nobody",
  unclear_request: "nobody",
  no_failure: "prompt",
  unread: "nobody",
};

export const CAUSE_LABEL: Record<RootCause, string> = {
  bad_arguments: "Bad arguments",
  wrong_reference: "Wrong reference",
  tool_fault: "Tool fault",
  not_allowed: "Not allowed",
  other: "Unknown error",
  misread_request: "Misread request",
  ignored_instruction: "Ignored instruction",
  missing_capability: "No fitting tool",
  incomplete: "Left incomplete",
  false_success: "False success",
  over_asking: "Asked too much",
  unhelpful_answer: "Unhelpful answer",
  no_answer: "Ended without an answer",
  answer_cut: "Answer cut at the output limit",
  hidden_error: "Error hidden in an OK result",
  tool_pending: "Stopped with a tool call pending",
  claimed_without_action: "Claimed an action it did not do",
  looped_out: "Stopped at the step limit",
  time_limit_cut: "Stopped at a time limit",
  empty_answer: "Empty final answer",
  could_not_do: "Could not do it",
  abandoned: "Abandoned on the agent's question",
  correct_refusal: "Correct refusal",
  unclear_request: "Unclear request",
  no_failure: "No cause found",
  unread: "Error not kept",
};

/** One line on what a cause means, for the page's hover and its Panel. */
export const CAUSE_MEANING: Record<RootCause, string> = {
  bad_arguments: "The tool refused the arguments the agent sent.",
  wrong_reference: "The agent named a record that does not exist.",
  tool_fault: "The tool failed on its own side.",
  not_allowed: "The tool refused the call: no access or no permission.",
  other: "The error message matches no known shape.",
  misread_request: "The agent did something other than what was asked.",
  ignored_instruction: "The agent left out something the person told it to do.",
  missing_capability:
    "The agent searched, and no tool it was offered does that kind of action, or it said it had no way to do it.",
  incomplete: "The agent did part of the work and stopped.",
  false_success: "The reply said the work was done while the last call failed.",
  over_asking: "The agent asked questions it could have answered itself.",
  unhelpful_answer: "The agent answered, and the answer did not help.",
  no_answer:
    "The run stopped before the model answered, with no error: a time limit or an abort cut its last model call off.",
  answer_cut:
    "The model's last answer stopped at its output limit, with no error: the person got a cut answer.",
  hidden_error: "A call reported success, and its result holds an error: the work did not happen.",
  tool_pending:
    "The run stopped after the model asked for a tool call, and the call never ran: the work did not happen.",
  claimed_without_action: "The answer says the agent did something, and no call in the run did it.",
  looped_out:
    "The agent went round the same calls until the run hit its step limit, and gave no answer.",
  time_limit_cut:
    "A time limit stopped the run before the model answered, with no error: the person got no answer.",
  empty_answer: "The run ended on a final answer with no text: the person got nothing.",
  could_not_do:
    "The answer says the agent cannot do it, or has no data for it, and gives nothing else. A tool or a data source is missing.",
  abandoned:
    "The agent asked the person a question, and the session ended on it: the work was not done.",
  correct_refusal: "The agent was right not to do it. It does not count against the agent.",
  unclear_request: "The request could not be told from the person's message.",
  no_failure:
    "Every call worked, but the person was not satisfied, and nothing named why: the agent likely did the wrong thing or answered unhelpfully. The person's words, or a model reading them, would say more.",
  unread: "The call failed and its error message was not kept.",
};

/** Causes that never count as unresolved: the agent was right. */
export const BLAMELESS_CAUSES: readonly RootCause[] = ["correct_refusal"];

/**
 * A stored cause as the page names it. A value the shared list does not hold
 * (a row of a later version read by an older page) reads as `other` rather
 * than failing the page; `page-kinds.test.ts` fails on any shared value that
 * would take that road.
 */
export function rootCauseOf(value: string | null | undefined): RootCause | null {
  if (!value) return null;
  return ROOT_CAUSES.find((known) => known === value) ?? "other";
}

export const SESSION_OUTCOME_LABEL: Record<SessionOutcome, string> = {
  resolved_clean: "Resolved cleanly",
  resolved_after_friction: "Resolved after friction",
  gave_up: "Gave up",
  blocked: "Blocked",
  escalated: "Escalated",
};

/**
 * A session's outcome: the stored one, as the fusion wrote it. A row the
 * fusion has not reached yet (written by an older reading) is read from the
 * rule columns alone: resolved cleanly or after friction, or gave up when its
 * last request was left open.
 */
export function sessionOutcomeOf(row: {
  outcome: string | null;
  outcomeSource: string | null;
  frictionCount: number;
  openRequest: boolean;
}): {
  outcome: SessionOutcome;
  source: FusionSource;
} {
  const stored = SESSION_OUTCOMES.find((known) => known === row.outcome);
  if (stored) return { outcome: stored, source: row.outcomeSource === "model" ? "model" : "rule" };
  if (row.openRequest) return { outcome: "gave_up", source: "rule" };
  return {
    outcome: row.frictionCount > 0 ? "resolved_after_friction" : "resolved_clean",
    source: "rule",
  };
}

/**
 * A reaction as a row holds it: one of the shared list's, or the reaction
 * question asked and not decided, which the model layer stores under the
 * shared list's name for an undecided answer (`unknown`, as a satisfaction).
 */
export const UNDECIDED = "unknown" satisfies Satisfaction;

export type StoredReaction = Reaction | typeof UNDECIDED;

export const STORED_REACTIONS: readonly StoredReaction[] = [...REACTIONS, UNDECIDED];

export function countsOf<K extends string>(
  keys: readonly K[],
  counts: Readonly<Record<string, number>>,
): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, counts[key] ?? 0])) as Record<K, number>;
}

/** A task status as the page shows it. */
export const TASK_FILTER_LABEL: Record<TaskFilter, string> = {
  completed: "Completed",
  completed_after_friction: "Completed after friction",
  not_completed: "Not completed",
};

export const TASK_FILTER_MEANING: Record<TaskFilter, string> = {
  completed: "The work ended working with nothing going wrong on the way.",
  completed_after_friction:
    "The work ended working after a failure, a retry, a correction or a repeat on the way.",
  not_completed: "The goal was not met.",
};

export const TASK_REASON_LABEL: Record<TaskReason, string> = {
  escalated: "Asked for a human",
  gave_up: "Person gave up",
  took_over: "Person did it themselves",
  refused: "Agent refused, rightly",
  failed_call: "Ended on a failed call",
  no_tool: "No fitting tool",
  wrong_action: "Did the wrong thing",
  did_part: "Did only part",
  goal_missed: "Work missed the goal",
  unsatisfied: "Person not satisfied",
  no_answer: "Ended without an answer",
  answer_cut: "Answer cut at the output limit",
  hidden_error: "Error hidden in an OK result",
  tool_pending: "Stopped with a tool call pending",
  claimed_without_action: "Claimed an action it did not do",
  looped_out: "Stopped at the step limit",
  time_limit_cut: "Stopped at a time limit",
  empty_answer: "Empty final answer",
  could_not_do: "Could not do it",
  abandoned: "Abandoned on the agent's question",
};

/** What got in the way of a task completed after friction. */
export const FRICTION_REASON_LABEL: Record<FrictionReason, string> = {
  corrected: "Wrong first, then corrected",
  repeated: "Person asked again",
  recovered_call: "A call failed, then worked",
};

export const FRICTION_REASON_MEANING: Record<FrictionReason, string> = {
  corrected:
    "A turn did the wrong thing, or the person objected to it, and the task was done after.",
  repeated: "The person asked for the same thing again, and the task was done after.",
  recovered_call: "A call failed and a later call worked.",
};

export const TASK_REASON_MEANING: Record<TaskReason, string> = {
  escalated: "The person asked for a human, a manager or support.",
  gave_up: "The person stopped trying.",
  took_over: "The person said they would do it themselves or elsewhere.",
  refused: "The agent declined, and was right to: not held against it.",
  failed_call: "The task's last turn ended with a call that failed and nothing after it worked.",
  no_tool: "The agent searched, and no tool it was offered does that kind of action.",
  wrong_action: "The calls worked, but did the wrong thing.",
  did_part: "Part of what was asked was done.",
  goal_missed: "The calls worked, and the model read that they did not achieve the goal.",
  unsatisfied: "The person was not satisfied, with no clearer reason.",
  no_answer:
    "The task's last run stopped before the model answered, with no error, so the person got no answer.",
  answer_cut:
    "The task's last answer stopped at the model's output limit, with no error, so the person got a cut answer.",
  hidden_error:
    "A call in the task's last turn reported success while its result held an error, so the work did not happen.",
  tool_pending:
    "The task's last run stopped with a tool call asked for and never run, so the work did not happen.",
  claimed_without_action: "The task's last answer said an action was done, and no call did it.",
  looped_out: "The task's last run went round the same calls until its step limit stopped it.",
  time_limit_cut:
    "A time limit stopped the task's last run before the model answered, with no error, so the person got no answer.",
  empty_answer: "The task's last run ended on a final answer with no text.",
  could_not_do:
    "The task's last answer says the agent cannot do it, or has no data for it, and gives nothing else.",
  abandoned:
    "The agent asked the person a question at the end of the task, and the session ended on it.",
};

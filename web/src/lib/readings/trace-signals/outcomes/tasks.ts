import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import type { FollowUp } from "@/lib/readings/trace-signals/outcomes/follow-ups";
import {
  type FrictionReason,
  type GoalSource,
  isFusionCause,
  type TaskReason,
  type TaskResult,
  type TaskTier,
  type TurnCause,
} from "@/lib/readings/trace-signals/outcomes/kinds";
import { leftOpen, searchedOnly } from "@/lib/readings/trace-signals/outcomes/read";

/**
 * TASKS: a session cut into goals and the work after each, and what each task
 * came to. Pure: stored turn rows in, task drafts out; no text, no call.
 *
 * SEGMENTATION. A task starts at a turn that states a goal and takes every
 * turn after it until the next one:
 *   - a turn whose message the model read as a request (`request = true`);
 *   - a turn whose message is not a request (`request = false`: "thanks",
 *     "no, the other one", "again please") never starts one: it belongs to
 *     the task before it;
 *   - without a model's reading (`request` null), a turn that follows up the
 *     one before it by rule (`followUp`, `follow-ups.ts`) belongs to its task:
 *     an objection or a pause always, a retry or a repeat only when the turn
 *     before did not succeed (after one that did, it is a fresh look);
 *   - any other turn is its own task: its goal is the agent's own tool search
 *     when the turn has one, else there is none.
 * A turn without the person's words that only searched (`searchedOnly`) is no
 * task: nothing was done in it that could be done or not. The exception is a
 * session that ends on `searchRunMinSearches` searches or more with no call
 * after them: the agent looked and looked and did nothing. That is a task whose
 * result is `unknown`: it may have found its answer or given up, and no
 * labelled case tells which.
 * So the same rule cuts a chat with messages, a trace-only agent behind the
 * search gateway, and a trace-only agent with no searches.
 *
 * RESULT, first match wins (`taskOutcome`):
 *   1. not completed: the person asked for a human, gave up or took over, on
 *      any turn of the task (escalated, gave_up, took_over);
 *   2. not completed, refused: the last turn was a correct refusal;
 *   3. not completed: the last turn got no successful call (failed_call, or
 *      no_tool when it ended on a search no listed tool fits);
 *   4. not completed: the last turn failed or did the wrong thing by the
 *      fusion of its answers (`trace_turn_outcomes.result`), or the person's
 *      next message objected to it (wrong_action, failed_call, unsatisfied);
 *      a turn that failed silently (`FUSION_CAUSES`) has the reason of the
 *      same name;
 *   5. the model's answer about the whole task, when it was asked: not
 *      achieved (goal_missed), partly (did_part); unsure or can't tell is
 *      `unknown`;
 *   6. unknown: the last reply only says something was not found, seen or
 *      reached, or it came after a failed call among calls that worked
 *      (`cantTell`), or only the agent's next reply suggests that the person
 *      objected (`replyReaction`), and neither the person nor the model took
 *      it as an answer;
 *   7. completed after friction: a call failed, or a turn was objected to on
 *      the way. Searching again is not friction: it is how an agent looks;
 *   8. completed: a call worked, or a model said the work was done;
 *   9. otherwise `unknown`: nothing worked and nothing failed.
 * The person's words outrank the model, and the model outranks a trace that
 * only shows calls working.
 */

/** One stored turn row as the task fold reads it. */
export interface TaskTurn {
  turnId: string;
  startedAt: Date;
  endedAt: Date;
  okCalls: number;
  failedCalls: number;
  /** Failure streaks in the turn. */
  streaks: number;
  unmetSearches: number;
  /** The fused result of the turn (`TURN_RESULTS`), when there is one. */
  result?: string | null;
  resultSource?: string | null;
  satisfaction?: string | null;
  reaction?: string | null;
  cause?: string | null;
  /** The model read the person's message as a request (true), not one (false), or did not read it (null). */
  request?: boolean | null;
  /** Searches the turn ran. */
  searches?: number;
  /** Calls the turn made, the ones that never reported an end included. */
  calls?: number;
  /** How the person took the turn as the agent's next reply shows it, where their own message was not read. */
  replyReaction?: string | null;
  /** How the turn follows the one before it, read by rule from the person's messages; absent when it starts something new. */
  followUp?: FollowUp | null;
  /**
   * The turn's reply only says something was not found, seen or reached
   * (`CANT_TELL`), or it came after a failed call among calls that worked
   * (`failureInDoubt`): a failure or a right answer. Read again with each reading, never stored.
   */
  cantTell?: boolean;
}

export interface TaskDraft {
  /** The first turn's id: the task's key. */
  taskId: string;
  turnIds: string[];
  startedAt: Date;
  endedAt: Date;
  goalSource: GoalSource;
  /** A rule joined a turn to it: what a model said of the task before that was about less of it. */
  joinedByRule: boolean;
}

/** The model's answer about a whole task: did its work achieve its goal. */
export const TASK_ANSWERS = ["achieved", "partly", "not_achieved", "cant_tell"] as const;

export type TaskAnswer = (typeof TASK_ANSWERS)[number];

/** Below this, an answer of the task question reads as "can't tell". */
export const TASK_ANSWER_MIN_PROBABILITY = 0.8;

export interface TaskVerdict {
  answer: TaskAnswer | "unknown";
  probability: number | null;
}

export interface TaskOutcome {
  result: TaskResult;
  /** Why it was not completed, or, completed after friction, what got in its way. */
  reason: TaskReason | FrictionReason | null;
  /** The turn cause behind the reason, when one is known (`bad_arguments`, `misread_request`…). */
  cause: string | null;
  /** The goal was checked: by the model's task answer, or by answers about the person's words. */
  checked: boolean;
  tier: TaskTier;
  source: "rule" | "model";
}

const byStart = (a: TaskTurn, b: TaskTurn): number =>
  a.startedAt.getTime() - b.startedAt.getTime() ||
  (a.turnId < b.turnId ? -1 : a.turnId > b.turnId ? 1 : 0);

/** The turn gave what it was asked for, as far as its own reading says. */
const succeeded = (turn: TaskTurn): boolean =>
  turn.cantTell !== true &&
  (turn.result ?? (turn.okCalls > 0 ? "completed" : null)) === "completed";

/** Whether a turn no model read goes on with the task `before` it. */
function continuesByRule(turn: TaskTurn, before: TaskTurn): boolean {
  if ((turn.request ?? null) !== null) return false;
  if (turn.followUp === "objection" || turn.followUp === "pause") return true;
  return (turn.followUp ?? null) !== null && !succeeded(before);
}

const LOST_AFTER_SEARCHES = resolveProblemThresholds().searchRunMinSearches;

/** Whether a turn that only searched did so often enough to show; one that follows up another task adds nothing to it. */
const searchesLedNowhere = (turn: TaskTurn): boolean =>
  (turn.searches ?? 0) >= LOST_AFTER_SEARCHES && (turn.followUp ?? null) === null;

/** A session's turns cut into tasks, in order. */
export function segmentTasks(turns: readonly TaskTurn[]): Array<TaskDraft & { turns: TaskTurn[] }> {
  const ordered = [...turns].sort(byStart);
  const out: Array<TaskDraft & { turns: TaskTurn[] }> = [];
  for (const [i, turn] of ordered.entries()) {
    if (searchedOnly(turn) && !(i === ordered.length - 1 && searchesLedNowhere(turn))) continue;
    const current = out.at(-1);
    const byRule = current !== undefined && continuesByRule(turn, current.turns.at(-1)!);
    // A message the model read as not a request belongs to the task before it.
    if (current && (turn.request === false || byRule)) {
      current.joinedByRule ||= byRule;
      current.turns.push(turn);
      current.turnIds.push(turn.turnId);
      current.endedAt = turn.endedAt;
      continue;
    }
    const goalSource: GoalSource =
      turn.request === true
        ? "request"
        : turn.request === false
          ? "request"
          : (turn.searches ?? 0) > 0
            ? "search"
            : "none";
    out.push({
      taskId: turn.turnId,
      turnIds: [turn.turnId],
      startedAt: turn.startedAt,
      endedAt: turn.endedAt,
      goalSource,
      joinedByRule: false,
      turns: [turn],
    });
  }
  return out;
}

/** How the person took the turn: their own words, else what the agent's next reply shows. */
const reactionOf = (turn: TaskTurn): string | null => turn.reaction ?? turn.replyReaction ?? null;

/** The person objected to the turn, in their own words. */
const saidObjection = (turn: TaskTurn): boolean =>
  reactionOf(turn) !== "new_request" &&
  (turn.satisfaction === "unsatisfied" || ["corrects", "repeats"].includes(turn.reaction ?? ""));

/** Only the agent's next reply suggests that the person objected or asked for a human: a hint, not a proof. */
const inferredObjection = (turn: TaskTurn): boolean =>
  (turn.reaction ?? null) === null &&
  turn.satisfaction !== "satisfied" &&
  ["corrects", "repeats", "asks_human"].includes(turn.replyReaction ?? "");

const objected = (turn: TaskTurn): boolean =>
  saidObjection(turn) || (inferredObjection(turn) && turn.replyReaction !== "asks_human");

/** How much the task could be read from. */
export function tierOf(goalSource: GoalSource, turns: readonly TaskTurn[]): TaskTier {
  const inferred = turns.some((turn) => (turn.replyReaction ?? null) !== null);
  if (goalSource === "none") return inferred ? "tr" : "t0";
  if (goalSource === "search") return inferred ? "tr" : "t1";
  return turns.some(
    (turn) => (turn.satisfaction ?? null) !== null || (turn.reaction ?? null) !== null,
  )
    ? "t3"
    : "t2";
}

/** What a task came to, from its turns (in order) and, when it was asked, the model's answer about the whole task. */
export function taskOutcome(
  task: Pick<TaskDraft, "goalSource">,
  turns: readonly TaskTurn[],
  verdict: TaskVerdict | null,
): TaskOutcome {
  const ordered = [...turns].sort(byStart);
  const last = ordered.at(-1);
  const tier = tierOf(task.goalSource, ordered);
  const textRead = ordered.some(
    (turn) =>
      turn.resultSource === "model" ||
      (turn.satisfaction ?? null) !== null ||
      reactionOf(turn) !== null,
  );
  const asked = verdict !== null && verdict.answer !== "unknown";
  const source: TaskOutcome["source"] = textRead || asked ? "model" : "rule";
  const checked = textRead || asked;
  const no = (reason: TaskReason, cause: string | null = null): TaskOutcome => ({
    result: "not_completed",
    reason,
    cause,
    checked,
    tier,
    source,
  });
  if (!last) return { result: "unknown", reason: null, cause: null, checked: false, tier, source };

  // 1. The person walked away, on any turn of the task.
  if (ordered.some((turn) => turn.reaction === "asks_human")) return no("escalated");
  if (reactionOf(last) === "gives_up") return no("gave_up");
  if (reactionOf(last) === "takes_over") return no("took_over");
  // 2. A correct refusal.
  if (last.result === "refused" || last.cause === ("correct_refusal" satisfies TurnCause))
    return no("refused", "correct_refusal");
  // 3. Nothing in the last turn worked.
  if (leftOpen(last))
    return last.failedCalls > 0
      ? no("failed_call", last.cause ?? null)
      : no("no_tool", "missing_capability");
  // 4. The last turn failed or went wrong by its own reading, or the person objected to it.
  // A silent failure is its own reason, of the same name as its cause.
  if (last.result === "failed" && isFusionCause(last.cause)) return no(last.cause, last.cause);
  if (last.result === "failed")
    return no(
      last.cause && last.cause !== "false_success" ? "failed_call" : "wrong_action",
      last.cause ?? null,
    );
  if (last.result === "completed_wrong")
    return no(last.cause === "incomplete" ? "did_part" : "wrong_action", last.cause ?? null);
  // A correction says the work was the wrong thing, even with no cause named.
  if (saidObjection(last))
    return no(
      last.cause === "incomplete"
        ? "did_part"
        : last.cause || reactionOf(last) === "corrects"
          ? "wrong_action"
          : "unsatisfied",
      last.cause ?? null,
    );
  // 5. The model's answer about the whole task.
  if (verdict && verdict.answer !== "unknown") {
    const sure = verdict.probability === null || verdict.probability >= TASK_ANSWER_MIN_PROBABILITY;
    if (!sure || verdict.answer === "cant_tell")
      return { result: "unknown", reason: null, cause: null, checked, tier, source };
    if (verdict.answer === "not_achieved") return no("goal_missed");
    if (verdict.answer === "partly") return no("did_part", "incomplete");
  }
  // 6 to 8. It ended working.
  // A reply that only says something is missing: a failure or the answer. The person's own yes, or the model's, decides it.
  const saidGood =
    last.satisfaction === "satisfied" ||
    reactionOf(last) === "satisfied" ||
    verdict?.answer === "achieved";
  // The same holds where only the next reply suggests an objection.
  if ((last.cantTell || inferredObjection(last)) && !saidGood)
    return { result: "unknown", reason: null, cause: null, checked, tier, source };
  const worked = last.okCalls > 0 || last.result === "completed" || verdict?.answer === "achieved";
  if (!worked) return { result: "unknown", reason: null, cause: null, checked, tier, source };
  const friction = frictionOf(ordered);
  return {
    result: friction ? "completed_after_friction" : "completed",
    reason: friction?.reason ?? null,
    cause: friction?.cause ?? null,
    checked,
    tier,
    source,
  };
}

/**
 * What got in the way of a task that still ended working, the most telling
 * first: the person correcting the agent, then asking again, then a call that
 * failed before one worked. Null when nothing did. The cause is the turn's,
 * where one was read.
 */
function frictionOf(
  turns: readonly TaskTurn[],
): { reason: FrictionReason; cause: string | null } | null {
  const corrected = turns.find(
    (turn) =>
      turn.result === "completed_wrong" || (objected(turn) && reactionOf(turn) !== "repeats"),
  );
  if (corrected) return { reason: "corrected", cause: corrected.cause ?? null };
  const repeated = turns.find((turn) => objected(turn) && reactionOf(turn) === "repeats");
  if (repeated) return { reason: "repeated", cause: repeated.cause ?? null };
  const failed = turns.find((turn) => turn.streaks > 0 || turn.result === "failed");
  if (failed) return { reason: "recovered_call", cause: failed.cause ?? null };
  return null;
}

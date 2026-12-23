import { and, eq, sql } from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import { DEFAULT_PROBLEM_THRESHOLDS } from "@/lib/readings/trace-problems/thresholds";
import { loadRunToolCalls } from "@/lib/readings/trace-signals/outcomes/run-queries";
import { traceTaskOutcomes, traceTurnOutcomes } from "@/lib/readings/trace-signals/schema";
import {
  hiddenErrorCallIndex,
  type RunToolCall,
} from "@/lib/readings/trace-signals/signals/hidden-error";
import { loadRunTraces } from "@/lib/readings/trace-signals/signals/linked-runs-query";
import { endedInLoop } from "@/lib/readings/trace-signals/signals/loops";
import {
  CAUSE_LABEL,
  CAUSE_MEANING,
  type RootCause,
  rootCauseOf,
  TASK_REASON_LABEL,
  TASK_REASON_MEANING,
} from "@/lib/views/traces/sentiment/page-kinds";
import { occurrencesOf, type PageTurn } from "@/lib/views/traces/sentiment/page-model";

/**
 * Why the task a turn belongs to was not completed, for the turn page: the
 * task's result, its reason and cause with what the cause means, which of its
 * turns failed, and on that turn the calls behind the cause. The calls are
 * found by the same rules that named the cause (decision one-rule): the loop
 * by `endedInLoop` (`signals/loops.ts`), the hidden error by
 * `hiddenErrorCallIndex` (`signals/hidden-error.ts`). A pending call
 * (`signals/cut-off.ts`) is a model's request for a tool that never ran, so
 * no tool call shows it: it is marked at the end of the turn, as every other
 * cause is. A completed task has no failure to show.
 *
 * The failing turn is the one Root cause analysis opens: the task's latest
 * turn where something went wrong (`occurrencesOf`), else its last turn.
 * Closed values and ids only.
 */

/** One turn's call, as much as the marks read. */
export interface OutcomeCall {
  ordinal: number;
  kind: "search" | "invoke";
  targetId: string | null;
  occurredAt: string;
  outcome: string | null;
  tookMs: number | null;
}

/** A task as `trace_task_outcomes` holds it, as much as the turn page reads. */
export interface TaskOutcomeRow {
  taskId: string;
  turnIds: string[];
  result: string;
  reason: string | null;
  cause: string | null;
}

export type CallMarkKind = "loop" | "hidden_error";

/** A call behind the cause, by its ordinal on the turn page. */
export interface CallMark {
  ordinal: number;
  kind: CallMarkKind;
  label: string;
}

export interface TurnTaskOutcome {
  taskId: string;
  result: "not_completed";
  reason: string | null;
  reasonLabel: string;
  reasonMeaning: string | null;
  cause: RootCause | null;
  causeLabel: string | null;
  causeMeaning: string | null;
  /** How many turns the task took, and which of them this one is (from 1). */
  turns: number;
  ordinal: number;
  /** This turn is the failing one. */
  failing: boolean;
  failingTurnId: string;
  failingOrdinal: number;
  failingHref: string;
  /** On the failing turn: the calls behind the cause. Empty on any other turn. */
  marks: CallMark[];
  /** On the failing turn, when no call shows the cause: what is said at the end of the turn. */
  endMark: string | null;
}

export const MARK_LABEL: Record<CallMarkKind, string> = {
  loop: "Loop: the run went round these calls until its step limit stopped it",
  hidden_error: "Hidden error: this call reported OK, and its result holds an error",
};

const PENDING_END =
  "Pending call: the model asked for a tool, and the run stopped before the tool ran.";

/** The task's latest turn where something went wrong, else its last turn. */
export function failingTurnOf(
  task: Pick<TaskOutcomeRow, "turnIds">,
  turns: readonly PageTurn[],
): string {
  const wrong = new Set(
    turns.filter((turn) => occurrencesOf(turn).length > 0).map((turn) => turn.turnId),
  );
  return (
    [...task.turnIds].reverse().find((turnId) => wrong.has(turnId)) ?? task.turnIds.at(-1) ?? ""
  );
}

/** The calls the cause points to on its turn, found by the rule that named it. */
export function callMarksOf(
  cause: RootCause | null,
  calls: readonly OutcomeCall[],
  runToolCalls: readonly Pick<RunToolCall, "toolId" | "ok" | "resultError">[] | null,
): CallMark[] {
  const invokes = calls.filter(
    (call): call is OutcomeCall & { targetId: string } =>
      call.kind === "invoke" && call.targetId !== null,
  );
  const mark = (kind: CallMarkKind, list: readonly OutcomeCall[]): CallMark[] =>
    list.map((call) => ({ ordinal: call.ordinal, kind, label: MARK_LABEL[kind] }));
  if (cause === "looped_out") {
    const loop = endedInLoop(
      invokes.map((call) => ({
        toolId: call.targetId,
        at: Date.parse(call.occurredAt),
        outcome: call.outcome,
        tookMs: call.tookMs,
      })),
      DEFAULT_PROBLEM_THRESHOLDS,
    );
    if (!loop) return [];
    const inside = new Set(loop.toolIds);
    return mark(
      "loop",
      invokes.slice(loop.start).filter((call) => inside.has(call.targetId)),
    );
  }
  if (cause === "hidden_error" && runToolCalls) {
    const index = hiddenErrorCallIndex(runToolCalls);
    if (index === null) return [];
    // The run's k-th call of that tool is the turn's k-th call of it.
    const toolId = runToolCalls[index]!.toolId;
    const nth = runToolCalls.slice(0, index + 1).filter((call) => call.toolId === toolId).length;
    const onPage = invokes.filter((call) => call.targetId === toolId)[nth - 1];
    return onPage ? mark("hidden_error", [onPage]) : [];
  }
  return [];
}

export function turnTaskOutcomeOf(input: {
  projectId: string;
  turnId: string;
  task: TaskOutcomeRow;
  /** The task's turn rows with something to explain (`trace_turn_outcomes`). */
  turns: readonly PageTurn[];
  /** This turn's calls, in order. */
  calls: readonly OutcomeCall[];
  /** This turn's run tool calls with their result errors, when they were read. */
  runToolCalls: readonly Pick<RunToolCall, "toolId" | "ok" | "resultError">[] | null;
}): TurnTaskOutcome | null {
  const { task, turnId, projectId } = input;
  if (task.result !== "not_completed") return null;
  const failingTurnId = failingTurnOf(task, input.turns);
  const failingTurn = input.turns.find((turn) => turn.turnId === failingTurnId);
  const named = failingTurn
    ? occurrencesOf(failingTurn).find((occurrence) => occurrence.cause !== "no_failure")?.cause
    : undefined;
  const stored = rootCauseOf(task.cause);
  const cause = stored ?? named ?? null;
  const reason = task.reason as keyof typeof TASK_REASON_LABEL | null;
  const failing = failingTurnId === turnId;
  const marks = failing ? callMarksOf(cause, input.calls, input.runToolCalls) : [];
  const ended = cause ? CAUSE_LABEL[cause] : reason ? TASK_REASON_LABEL[reason] : "Not completed";
  return {
    taskId: task.taskId,
    result: "not_completed",
    reason: task.reason,
    reasonLabel: reason ? (TASK_REASON_LABEL[reason] ?? task.reason!) : "Not completed",
    reasonMeaning: reason ? (TASK_REASON_MEANING[reason] ?? null) : null,
    cause,
    causeLabel: cause ? CAUSE_LABEL[cause] : null,
    causeMeaning: cause ? CAUSE_MEANING[cause] : null,
    turns: task.turnIds.length,
    ordinal: task.turnIds.indexOf(turnId) + 1,
    failing,
    failingTurnId,
    failingOrdinal: task.turnIds.indexOf(failingTurnId) + 1,
    failingHref: `/project/${encodeURIComponent(projectId)}/traces/turns/${encodeURIComponent(failingTurnId)}`,
    marks,
    endMark:
      failing && marks.length === 0
        ? cause === "tool_pending"
          ? PENDING_END
          : `The task ended here: ${ended}.`
        : null,
  };
}

type OutcomeDb = Pick<ReturnType<typeof getDb>, "select">;

/** The task this turn belongs to and the rows to explain it; null when it has none or it was completed. */
export async function loadTurnTaskOutcome(
  db: OutcomeDb,
  projectId: string,
  turnId: string,
  calls: readonly OutcomeCall[],
): Promise<TurnTaskOutcome | null> {
  const [task] = await db
    .select({
      taskId: traceTaskOutcomes.taskId,
      turnIds: traceTaskOutcomes.turnIds,
      result: traceTaskOutcomes.result,
      reason: traceTaskOutcomes.reason,
      cause: traceTaskOutcomes.cause,
    })
    .from(traceTaskOutcomes)
    .where(
      and(
        eq(traceTaskOutcomes.projectId, projectId),
        sql`${traceTaskOutcomes.turnIds} @> array[${turnId}]::uuid[]`,
      ),
    )
    .limit(1);
  if (!task || task.result !== "not_completed") return null;
  const turns = await db
    .select({
      turnId: traceTurnOutcomes.turnId,
      sessionId: traceTurnOutcomes.sessionId,
      startedAt: traceTurnOutcomes.startedAt,
      endedAt: traceTurnOutcomes.endedAt,
      cause: traceTurnOutcomes.cause,
      causeSource: traceTurnOutcomes.causeSource,
      failures: traceTurnOutcomes.failures,
      unmetSearches: traceTurnOutcomes.unmetSearches,
      satisfaction: traceTurnOutcomes.satisfaction,
      reaction: traceTurnOutcomes.reaction,
    })
    .from(traceTurnOutcomes)
    .where(
      and(
        eq(traceTurnOutcomes.projectId, projectId),
        sql`${traceTurnOutcomes.turnId} = any(array[${sql.join(
          task.turnIds.map((id) => sql`${id}`),
          sql`, `,
        )}]::uuid[])`,
      ),
    );
  const pageTurns: PageTurn[] = turns.map((row) => ({ ...row, costUsd: null }));
  const base = { projectId, turnId, task, turns: pageTurns, calls };
  const first = turnTaskOutcomeOf({ ...base, runToolCalls: null });
  // The hidden error's call is read from the run's tool call results (ClickHouse), only where it is the cause.
  if (!first?.failing || first.cause !== "hidden_error") return first;
  const traces = (await loadRunTraces(projectId, [turnId], db)).get(turnId);
  if (!traces || traces.size === 0) return first;
  const byTrace = await loadRunToolCalls(projectId, [...traces]);
  const runToolCalls = [...byTrace.values()].flat().sort((a, b) => a.at - b.at);
  return turnTaskOutcomeOf({ ...base, runToolCalls });
}

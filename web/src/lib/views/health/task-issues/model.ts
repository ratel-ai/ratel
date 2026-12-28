import type { IssueWhereabouts, ProblemKind } from "@/lib/readings/trace-problems/types";
import { isFusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import { MISSING_ABILITY_KIND } from "@/lib/views/health/missing-abilities/model";
import { type TaskFilter, taskFilterOf } from "@/lib/views/traces/sentiment/page-paths";
import { CAUSE_ISSUES } from "./cause-issues";

/**
 * The one connection between tasks and issues: which issue failed or slowed
 * down each task. The links between Root cause analysis and the issues, an
 * issue's panel, the 80% message and MCP all read it, so they never disagree.
 *
 * An issue belongs to a task when it happened in the task's session between
 * its start and its end. Of those a task has one main issue at most, and only
 * when it failed or needed a retry:
 *   - it ended on a failed call, or a call failed and a later one worked: the
 *     issue of the last call that failed (its tool and its error). Where no
 *     listed issue tells it, an error the list leaves out stands in, when it
 *     hurt tasks in enough sessions (`provenByTasks`);
 *   - it failed silently: the issue that shares the cause's rule (`CAUSE_ISSUES`);
 *   - the agent could not do it: the ability it is missing.
 * A correction by the person, the wrong work, a claim with no action and a
 * person who went away have none: no issue tells them. The main issue is
 * always one with a panel of its own, so a link to it always opens. A failed or
 * slowed-down task with none says why (`NoIssueReason`). Pure.
 */

/** A stored task, as much of it as the matching reads. */
export interface IssueTask {
  taskId: string;
  sessionId: string;
  startedAt: Date;
  endedAt: Date;
  result: string;
  reason: string | null;
  cause: string | null;
}

/** A session issue the window's list shows. */
export interface ListedIssue {
  id: string;
  kind: ProblemKind;
  subjectKey: string;
  toolIds: readonly string[];
}

/** Why no issue explains a failed or slowed-down task. */
export type NoIssueReason =
  /** Its error was seen in fewer sessions than an issue needs. */
  | "few_sessions"
  /** Its error is common enough, and too small or too unclear for a row. */
  | "not_listed"
  /** Nothing failed that other tasks could share. */
  | "no_failed_call";

export interface TaskIssue {
  /** The issue that failed the task, or that got in its way; null when no listed issue did. */
  main: string | null;
  /** The other listed issues that happened in it. */
  also: readonly string[];
  /** Set for a failed or slowed-down task with no main issue. */
  why?: NoIssueReason;
}

export interface TaskIssuesInput {
  tasks: readonly IssueTask[];
  issues: readonly ListedIssue[];
  /** Errors that stand in where no listed issue tells the failed call. */
  unlisted?: readonly ListedIssue[];
  /** The sessions an issue needs. */
  minSessions: number;
  whereabouts: IssueWhereabouts;
  /** The missing ability of each `could_not_do` task that has a listed one, by task id. */
  abilityOf: ReadonlyMap<string, string>;
}

/** Issues about the same failing calls, told only where the error itself is not listed. */
const ABOUT_FAILED_CALLS: readonly ProblemKind[] = ["ended_on_failure", "retry_while_failing"];

type Placed = { issue: ListedIssue; endAt: number };

function bySession<T extends { sessionId: string }>(items: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const own = out.get(item.sessionId);
    if (own) own.push(item);
    else out.set(item.sessionId, [item]);
  }
  return out;
}

/** The main issue of every task, and the others seen in it, by task id. */
export function matchTaskIssues(input: TaskIssuesInput): Map<string, TaskIssue> {
  const listed = new Map(input.issues.map((issue) => [issue.id, issue]));
  const unlisted = new Set((input.unlisted ?? []).map((issue) => issue.id));
  const errorSessions = new Map<string, Set<string>>();
  for (const { errorGroup, sessionId } of input.whereabouts.failedCalls)
    errorSessions.set(errorGroup, (errorSessions.get(errorGroup) ?? new Set()).add(sessionId));
  const occurrences = bySession(input.whereabouts.occurrences);
  const failedCalls = bySession(input.whereabouts.failedCalls);
  /** The issues a failed call is counted under, the one that names it best first. */
  const issuesOfCall = (call: { toolId: string; errorGroup: string }): ListedIssue[] =>
    [
      `error_group:${call.errorGroup}`,
      `never_works:${call.toolId}`,
      `error_burst:${call.errorGroup}`,
    ].flatMap((id) => listed.get(id) ?? []);

  const out = new Map<string, TaskIssue>();
  for (const task of input.tasks) {
    const from = task.startedAt.getTime();
    const to = task.endedAt.getTime();
    // Oldest first, so the last one is the one the task ended on.
    const failed = (failedCalls.get(task.sessionId) ?? [])
      .filter((call) => call.at >= from && call.at <= to)
      .sort((a, b) => a.at - b.at);
    const placed = (occurrences.get(task.sessionId) ?? [])
      .filter((one) => one.startAt <= to && one.endAt >= from)
      .flatMap((one): Placed[] => {
        const issue = listed.get(one.problemId);
        // Told from its failed calls, each at its own time.
        return issue && issue.kind !== "never_works" ? [{ issue, endAt: one.endAt }] : [];
      })
      .sort((a, b) => a.endAt - b.endAt);

    const ofFailedCall = (): string | null => {
      const last = failed.at(-1);
      if (!last) return null;
      const [named] = issuesOfCall(last);
      if (named) return named.id;
      const about = placed.findLast(
        ({ issue }) =>
          ABOUT_FAILED_CALLS.includes(issue.kind) && issue.toolIds.includes(last.toolId),
      );
      if (about) return about.issue.id;
      const own = `error_group:${last.errorGroup}`;
      return unlisted.has(own) ? own : null;
    };
    const ofSilentCause = (cause: string | null): string | null => {
      if (!isFusionCause(cause)) return null;
      const kinds = CAUSE_ISSUES[cause];
      if (kinds === null) return null;
      if (kinds === MISSING_ABILITY_KIND) return input.abilityOf.get(task.taskId) ?? null;
      for (const kind of kinds) {
        const found = placed.findLast(({ issue }) => issue.kind === kind);
        if (found) return found.issue.id;
      }
      return null;
    };
    const mainOf = (): string | null => {
      if (task.result === "not_completed")
        return task.reason === "failed_call" ? ofFailedCall() : ofSilentCause(task.reason);
      if (task.result === "completed_after_friction" && task.reason === "recovered_call")
        return ofFailedCall() ?? ofSilentCause(task.cause);
      return null;
    };

    const whyNone = (): NoIssueReason | null => {
      const result = taskFilterOf(task);
      if (result !== "not_completed" && result !== "completed_after_friction") return null;
      const byCall = task.reason === "failed_call" || task.reason === "recovered_call";
      const last = byCall ? failed.at(-1) : undefined;
      if (!last) return "no_failed_call";
      const sessions = errorSessions.get(last.errorGroup)?.size ?? 0;
      return sessions < input.minSessions ? "few_sessions" : "not_listed";
    };

    const main = mainOf();
    const why = main ? null : whyNone();
    const seen = new Set([
      ...failed.flatMap(issuesOfCall).map((issue) => issue.id),
      ...placed.map(({ issue }) => issue.id),
    ]);
    if (main) seen.delete(main);
    if (main || why || seen.size > 0)
      out.set(task.taskId, { main, also: [...seen], ...(why ? { why } : {}) });
  }
  return out;
}

/** Of the errors the list leaves out, the ones that failed or slowed down tasks in enough sessions. */
export function provenByTasks<T extends ListedIssue>(
  unlisted: readonly T[],
  tasks: readonly IssueTask[],
  matched: ReadonlyMap<string, TaskIssue>,
  minSessions: number,
): T[] {
  const sessions = new Map<string, Set<string>>();
  for (const task of tasks) {
    const main = matched.get(task.taskId)?.main;
    if (main) sessions.set(main, (sessions.get(main) ?? new Set()).add(task.sessionId));
  }
  return unlisted.filter(({ id }) => (sessions.get(id)?.size ?? 0) >= minSessions);
}

/** What one issue does to the window's tasks. */
export interface IssueTaskCounts {
  /** Tasks not completed whose main issue it is, newest first. */
  failed: readonly string[];
  /** Tasks completed after friction whose main issue it is, newest first. */
  slowed: readonly string[];
  /** Tasks it was seen in that have another main issue, or none. */
  also: number;
  /** `failed` over every failed task of the window, in [0, 1]. */
  failedShare: number;
  /** `slowed` over every task completed after friction, in [0, 1]. */
  slowedShare: number;
}

export interface TaskIssueCounts {
  /** Every task of the window that failed, and that was completed after friction. */
  failed: number;
  slowed: number;
  /** By issue id; an issue seen in no task is absent. */
  issues: ReadonlyMap<string, IssueTaskCounts>;
  /** The failed and slowed-down tasks with no main issue. */
  none: { failed: number; slowed: number; failedShare: number; slowedShare: number };
}

/** Whether an issue failed or slowed down any task: only then do its task numbers show. */
export const hurtsTasks = (row: { failed: number; slowed: number }): boolean =>
  row.failed + row.slowed > 0;

const share = (part: number, whole: number): number => (whole > 0 ? part / whole : 0);

/** The window's tasks counted by issue: the shares of every issue and of no issue add up to 1. */
export function countTaskIssues(
  tasks: readonly IssueTask[],
  matched: ReadonlyMap<string, TaskIssue>,
): TaskIssueCounts {
  const newest = [...tasks].sort(
    (a, b) => b.endedAt.getTime() - a.endedAt.getTime() || (a.taskId < b.taskId ? -1 : 1),
  );
  const totals: Record<TaskFilter, number> = {
    completed: 0,
    completed_after_friction: 0,
    not_completed: 0,
  };
  const none = { failed: 0, slowed: 0 };
  const drafts = new Map<string, { failed: string[]; slowed: string[]; also: number }>();
  const draftOf = (id: string) => {
    const own = drafts.get(id) ?? { failed: [], slowed: [], also: 0 };
    drafts.set(id, own);
    return own;
  };
  for (const task of newest) {
    const result = taskFilterOf(task);
    if (!result) continue;
    totals[result] += 1;
    const { main = null, also = [] } = matched.get(task.taskId) ?? {};
    for (const id of also) draftOf(id).also += 1;
    if (result === "not_completed") {
      if (main) draftOf(main).failed.push(task.taskId);
      else none.failed += 1;
    } else if (result === "completed_after_friction") {
      if (main) draftOf(main).slowed.push(task.taskId);
      else none.slowed += 1;
    }
  }
  const failed = totals.not_completed;
  const slowed = totals.completed_after_friction;
  return {
    failed,
    slowed,
    issues: new Map(
      [...drafts].map(([id, own]) => [
        id,
        {
          ...own,
          failedShare: share(own.failed.length, failed),
          slowedShare: share(own.slowed.length, slowed),
        },
      ]),
    ),
    none: {
      ...none,
      failedShare: share(none.failed, failed),
      slowedShare: share(none.slowed, slowed),
    },
  };
}

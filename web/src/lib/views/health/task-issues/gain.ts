import { type FixEstimate, fixEstimate } from "@/lib/views/health/task-economics/model";
import type { PageTask } from "@/lib/views/traces/sentiment/page-model";
import { taskFilterOf } from "@/lib/views/traces/sentiment/page-paths";
import type { TaskIssue } from "./model";

/**
 * What fixing issues can gain, and what a shipped fix changed: the numbers of
 * task economics (`fixEstimate`) over the tasks whose main issue is one of
 * them. A ceiling, so its sentence says "up to"; a fix tested on past runs
 * counts only the share of the asks its test solved (`tested`). Pure.
 */

interface FromTo {
  from: number;
  to: number;
}

export interface IssueGain {
  /** Task completion, in [0, 1]; the same twice when the issues failed none. */
  completion: FromTo | null;
  /** The cost per successful task in USD; null when it is not known. */
  cost: FromTo | null;
  /** The part of the tasks whose cost is known, in [0, 1]. */
  coverage: number | null;
  /** The asks a test on past runs solved: the numbers count that share only. Absent, they are a ceiling. */
  tested?: SolvedAsks;
}

/** Of the past asks that failed without the fix, how many its test solved. */
export interface SolvedAsks {
  solved: number;
  of: number;
}

type GainTask = Pick<PageTask, "taskId" | "result" | "priced" | "storedCostUsd" | "endedAt">;
type Matched = ReadonlyMap<string, TaskIssue>;

/** The window's numbers now and with these issues gone, over the union of their tasks. */
export function estimateOf(
  tasks: readonly GainTask[],
  matched: Matched,
  issueIds: ReadonlySet<string>,
): FixEstimate {
  const fixed = new Set(
    [...matched].flatMap(([taskId, { main }]) => (main && issueIds.has(main) ? [taskId] : [])),
  );
  return fixEstimate(
    tasks.map((task) => ({
      taskId: task.taskId,
      result: task.result,
      priced: task.priced === true,
      costUsd: task.storedCostUsd ?? 0,
    })),
    fixed,
  );
}

/** What fixing these issues can gain; null when there is nothing to say. */
export function issueGain(
  tasks: readonly GainTask[],
  matched: Matched,
  issueIds: ReadonlySet<string>,
  tested: SolvedAsks | null = null,
): IssueGain | null {
  const hurts = ({ taskId }: GainTask) => {
    const main = matched.get(taskId)?.main;
    return main !== null && main !== undefined && issueIds.has(main);
  };
  if (!tasks.some(hurts)) return null;
  const { now, after: all } = estimateOf(tasks, matched, issueIds);
  const after = tested ? partly(now, all, tested.solved / tested.of) : all;
  const completion =
    now.successRate !== null && after.successRate !== null
      ? { from: now.successRate, to: after.successRate }
      : null;
  const cost =
    now.costPerSuccess !== null && after.costPerSuccess !== null
      ? { from: now.costPerSuccess, to: after.costPerSuccess }
      : null;
  return completion || cost
    ? { completion, cost, coverage: now.coverage, ...(tested ? { tested } : {}) }
    : null;
}

/** The numbers when only a share of the tasks is fixed, whichever they are: the counts and the spend move in proportion. */
function partly(
  now: FixEstimate["now"],
  all: FixEstimate["after"],
  share: number,
): Pick<FixEstimate["after"], "successRate" | "costPerSuccess"> {
  const between = (from: number, to: number) => from + (to - from) * share;
  const priced = between(now.pricedSuccessful, all.pricedSuccessful);
  return {
    successRate:
      now.successRate === null || all.successRate === null
        ? null
        : between(now.successRate, all.successRate),
    costPerSuccess:
      now.spendUsd === null || all.spendUsd === null || priced === 0
        ? null
        : between(now.spendUsd, all.spendUsd) / priced,
  };
}

/** An issue's failed tasks before its fix was marked applied, and since. */
export interface MeasuredTasks {
  /** ISO time the fix was applied. */
  fixedAt: string;
  before: { tasks: number; failed: number };
  since: { tasks: number; failed: number };
}

/** Before and since the fix, inside the window; null when either side has fewer tasks than `minTasks`. */
export function measuredTasks(
  tasks: readonly GainTask[],
  matched: Matched,
  issueId: string,
  fixedAt: Date,
  minTasks: number,
): MeasuredTasks | null {
  const before = { tasks: 0, failed: 0 };
  const since = { tasks: 0, failed: 0 };
  for (const task of tasks) {
    const result = taskFilterOf(task);
    if (!result) continue;
    const side = task.endedAt < fixedAt ? before : since;
    side.tasks += 1;
    if (result === "not_completed" && matched.get(task.taskId)?.main === issueId) side.failed += 1;
  }
  const least = Math.max(1, minTasks);
  if (before.tasks < least || since.tasks < least) return null;
  return { fixedAt: fixedAt.toISOString(), before, since };
}

/** "89.6%", and "90%" for a whole one. */
export const rateText = (value: number): string => `${Number((value * 100).toFixed(1))}%`;

/** A cost small enough that cents hide the change: "$0.0212"; "$1.24" from a dollar up. */
export const costText = (usd: number): string => `$${usd.toFixed(usd >= 1 ? 2 : 4)}`;

/** The points task completion gains, one decimal: the difference of the two rates as they read, so the three agree. */
export const gainPoints = ({ from, to }: FromTo): number => {
  const tenths = (value: number) => Math.round(Number((value * 100).toFixed(1)) * 10);
  return (tenths(to) - tenths(from)) / 10;
};

/** How much the cost moves, as a share of today's; null when the two read the same. */
export function costMove({ from, to }: FromTo): { lower: boolean; share: string } | null {
  if (from <= 0 || costText(from) === costText(to)) return null;
  return { lower: to < from, share: rateText(Math.abs(to - from) / from) };
}

/** The cost part: "cost per successful task up to 10% lower ($0.0212 to $0.0191)". */
function costPart(cost: FromTo, atMost: string): string {
  const [from, to] = [costText(cost.from), costText(cost.to)];
  if (from === to) return `cost per successful task stays at ${from}`;
  const move = costMove(cost);
  return move
    ? `cost per successful task ${atMost} ${move.share} ${move.lower ? "lower" : "higher"} (${from} to ${to})`
    : `cost per successful task ${atMost} ${to} (from ${from})`;
}

/**
 * "Task completion up to 93.7% (from 89.6%), cost per successful task up to 5% lower ($0.0212 to
 * $0.0201)."; "about" in place of "up to" once a test on past runs says how much of it to expect.
 */
export function gainText(gain: IssueGain): string {
  const { completion, cost, coverage } = gain;
  const atMost = gain.tested ? "about" : "up to";
  const parts = [
    ...(completion
      ? [
          rateText(completion.from) === rateText(completion.to)
            ? `task completion stays at ${rateText(completion.from)}`
            : `task completion ${atMost} ${rateText(completion.to)} (from ${rateText(completion.from)})`,
        ]
      : []),
    ...(cost ? [costPart(cost, atMost)] : []),
  ].join(", ");
  const known =
    cost && coverage !== null && coverage < 1
      ? ` The cost is known for ${rateText(coverage)} of tasks.`
      : "";
  return `${parts.replace(/^./, (letter) => letter.toUpperCase())}.${known}`;
}

/** "Since the fix it failed 1 of 300 tasks (0.3%). Before: 12 of 500 (2.4%)." */
export function measuredText({ before, since }: MeasuredTasks): string {
  const of = (side: { tasks: number; failed: number }) =>
    `${side.failed.toLocaleString("en-US")} of ${side.tasks.toLocaleString("en-US")}`;
  return `Since the fix it failed ${of(since)} tasks (${rateText(since.failed / since.tasks)}). Before: ${of(before)} (${rateText(before.failed / before.tasks)}).`;
}

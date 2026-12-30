import {
  TASK_FILTERS,
  type TaskFilter,
  taskFilterOf,
} from "@/lib/views/traces/sentiment/page-paths";

/**
 * Task economics: traffic, successful tasks, the success rate and the cost per
 * successful task (ADR 0038). The definitions live here and nowhere else; the
 * loader, Agent health, the Overview and MCP all read them.
 *
 * - Traffic: the tasks that ended in the window and have a result
 *   (`completed`, `completed_after_friction`, `not_completed`). `unknown` tasks
 *   are left out and counted in a note.
 * - Successful: `completed` plus `completed_after_friction`. Friction keeps its own line.
 * - Success rate: successful ÷ traffic.
 * - Cost per successful task: the spend of every priced task, failed ones
 *   included, ÷ the successful priced tasks. A task is priced when every model
 *   call linked to it has a price. Unpriced tasks are left out of both sides,
 *   and the coverage (priced ÷ traffic) shows beside it. No priced task or no
 *   priced success gives null, never 0.
 */

/** Tasks of one UTC day and one stored result, summed in SQL. */
export interface TaskGroup {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  result: string;
  tasks: number;
  /** Of `tasks`, those with `priced = true`. */
  pricedTasks: number;
  /** The summed cost of the priced ones, in USD. */
  costUsd: number;
}

export interface EconomicsNumbers {
  /** Tasks with a result. */
  traffic: number;
  completed: number;
  friction: number;
  failed: number;
  successful: number;
  /** successful ÷ traffic; null with no traffic. */
  successRate: number | null;
  /** Tasks with no result, left out of every number above. */
  unknown: number;
  pricedTasks: number;
  pricedSuccessful: number;
  /** What the priced tasks cost; null with no priced task. */
  spendUsd: number | null;
  /** spendUsd ÷ pricedSuccessful; null with no priced task or no priced success. */
  costPerSuccess: number | null;
  /** pricedTasks ÷ traffic; null with no traffic. */
  coverage: number | null;
}

/** The numbers of any set of task groups (pure). */
export function taskEconomics(
  groups: ReadonlyArray<Pick<TaskGroup, "result" | "tasks" | "pricedTasks" | "costUsd">>,
): EconomicsNumbers {
  let completed = 0;
  let friction = 0;
  let failed = 0;
  let unknown = 0;
  let pricedTasks = 0;
  let pricedSuccessful = 0;
  let spend = 0;
  for (const group of groups) {
    const filter = taskFilterOf(group);
    if (!filter) {
      unknown += group.tasks;
      continue;
    }
    if (filter === "completed") completed += group.tasks;
    else if (filter === "completed_after_friction") friction += group.tasks;
    else failed += group.tasks;
    pricedTasks += group.pricedTasks;
    if (filter !== "not_completed") pricedSuccessful += group.pricedTasks;
    if (group.pricedTasks > 0) spend += group.costUsd;
  }
  const traffic = completed + friction + failed;
  const successful = completed + friction;
  const spendUsd = pricedTasks > 0 ? spend : null;
  return {
    traffic,
    completed,
    friction,
    failed,
    successful,
    successRate: traffic > 0 ? successful / traffic : null,
    unknown,
    pricedTasks,
    pricedSuccessful,
    spendUsd,
    costPerSuccess: spendUsd !== null && pricedSuccessful > 0 ? spendUsd / pricedSuccessful : null,
    coverage: traffic > 0 ? pricedTasks / traffic : null,
  };
}

/** What a task of one status took on average. */
export interface StatusAverages {
  status: TaskFilter;
  tasks: number;
  /** Tool calls a task; null with no task, or when the whole window has no tool call. */
  toolCalls: number | null;
  /** Cost of a priced task, in USD; null with no priced task. */
  costUsd: number | null;
}

/**
 * The averages of each status, in the order the console lists them. A window with no tool call at
 * all is an agent that sends none, so it gives null: a 0 would say its tasks needed no tool (pure).
 */
export function statusAverages(
  groups: ReadonlyArray<Pick<TaskGroup, "result" | "tasks" | "pricedTasks" | "costUsd">>,
  /** Tool calls by stored result. */
  toolCalls: ReadonlyMap<string, number>,
): StatusAverages[] {
  const sent = TASK_FILTERS.some((status) => (toolCalls.get(status) ?? 0) > 0);
  return TASK_FILTERS.map((status) => {
    const numbers = taskEconomics(groups.filter((group) => group.result === status));
    return {
      status,
      tasks: numbers.traffic,
      toolCalls:
        sent && numbers.traffic > 0 ? (toolCalls.get(status) ?? 0) / numbers.traffic : null,
      costUsd: numbers.spendUsd === null ? null : numbers.spendUsd / numbers.pricedTasks,
    };
  });
}

/** A task as the estimate of a fix reads it. */
export interface EstimateTask {
  taskId: string;
  result: string;
  /** Every model call linked to it has a price. */
  priced: boolean;
  costUsd: number;
}

/** The numbers today and the most a fix can make of them; `after` is a ceiling, never a promise. */
export interface FixEstimate {
  now: EconomicsNumbers;
  after: EconomicsNumbers;
}

/** One task as a group of one, for the definitions above. */
const groupOfOne = ({ result, priced, costUsd }: Omit<EstimateTask, "taskId">): TaskGroup => ({
  day: "",
  result,
  tasks: 1,
  pricedTasks: priced ? 1 : 0,
  costUsd: priced ? costUsd : 0,
});

/**
 * The window's numbers if the tasks in `fixed` had gone well: each failed or
 * slowed-down one is completed without friction, and costs what the priced
 * tasks completed without friction cost on average. That can be more than the
 * task cost before, so the cost per successful task can go up. Several fixes
 * are one set of tasks: a task in two of them counts once, and gains are never
 * added. An unpriced task stays out of the cost. With no priced task completed
 * without friction there is nothing to price a fixed one with, so the cost
 * after is null (pure).
 */
export function fixEstimate(
  tasks: readonly EstimateTask[],
  fixed: ReadonlySet<string>,
): FixEstimate {
  const clean = taskEconomics(tasks.filter((task) => task.result === "completed").map(groupOfOne));
  const usual = clean.costPerSuccess;
  const after = taskEconomics(
    tasks.map((task) => {
      const filter = taskFilterOf(task);
      return groupOfOne(
        fixed.has(task.taskId) && filter !== null && filter !== "completed"
          ? { result: "completed", priced: task.priced, costUsd: usual ?? 0 }
          : task,
      );
    }),
  );
  return {
    now: taskEconomics(tasks.map(groupOfOne)),
    after: usual === null ? { ...after, spendUsd: null, costPerSuccess: null } : after,
  };
}

/** The window against the one before it. Counts and cost as a relative change, the rate in points. */
export interface EconomicsChange {
  traffic: number | null;
  successRate: number | null;
  successful: number | null;
  costPerSuccess: number | null;
}

const relative = (now: number | null, before: number | null): number | null =>
  now === null || before === null || before === 0 ? null : (now - before) / before;

/**
 * The change from the previous window of the same length, only when both
 * windows have at least `minTasks` tasks; otherwise null (pure).
 */
export function economicsChange(
  current: EconomicsNumbers,
  previous: EconomicsNumbers,
  minTasks: number,
): EconomicsChange | null {
  if (current.traffic < minTasks || previous.traffic < minTasks) return null;
  return {
    traffic: relative(current.traffic, previous.traffic),
    successRate:
      current.successRate === null || previous.successRate === null
        ? null
        : current.successRate - previous.successRate,
    successful: relative(current.successful, previous.successful),
    costPerSuccess: relative(current.costPerSuccess, previous.costPerSuccess),
  };
}

const DAY_MS = 86_400_000;
const utcDay = (at: Date) => at.toISOString().slice(0, 10);

/** Every UTC day the window `[from, to)` touches, oldest first (pure). */
export function windowDaysOf(from: Date, to: Date): string[] {
  const days: string[] = [];
  const last = utcDay(new Date(Math.max(from.getTime(), to.getTime() - 1)));
  for (let at = Date.parse(utcDay(from)); ; at += DAY_MS) {
    const day = utcDay(new Date(at));
    days.push(day);
    if (day >= last) break;
  }
  return days;
}

/**
 * Tasks a day on average, from the first day with a task to the window's end: the days before an
 * agent sent anything do not count, a quiet day after that does. A window of N days touches N+1
 * UTC days, so it never divides by more than N. Null with no task (pure).
 */
export function averageDailyTasks(
  report: Pick<TaskEconomicsReport, "totals" | "days" | "windowDays">,
): number | null {
  const first = report.days.findIndex((day) => day.traffic > 0);
  if (first < 0) return null;
  return report.totals.traffic / Math.min(report.days.length - first, report.windowDays);
}

/** One task with a result, read for the intent split. */
export interface IntentTask {
  taskId: string;
  result: string;
  priced: boolean | null;
  costUsd: number | null;
}

export type EconomicsNoteKind =
  | "unknown_left_out"
  | "unpriced_left_out"
  | "intents_capped"
  | "sessions_without_result"
  | "answers_not_checked"
  | "no_comparison";

export interface EconomicsNote {
  kind: EconomicsNoteKind;
  text: string;
}

/** How many of the window's sessions the numbers cover. */
export interface SessionCoverage {
  /** Sessions with any activity in the window. */
  seen: number;
  /** Of `seen`, those with a task that has a result. */
  withResult: number;
}

export interface TaskEconomicsReport {
  windowDays: number;
  from: Date;
  to: Date;
  totals: EconomicsNumbers;
  /** The previous window of the same length; null when either window is too small to compare. */
  previous: EconomicsNumbers | null;
  change: EconomicsChange | null;
  /** What a task of each status took on average. */
  averages: StatusAverages[];
  /** Every UTC day the window touches, oldest first. */
  days: Array<EconomicsNumbers & { day: string }>;
  /** By the intent of each task's first turn, most traffic first; `id: null` is "No intent". */
  intents: Array<EconomicsNumbers & { id: string | null; label: string }>;
  /** More tasks than the intent split reads: the intents cover the newest ones only. */
  capped: boolean;
  /** Null when the sessions could not be counted. */
  sessions: SessionCoverage | null;
  /**
   * Tasks whose answer a model checked. With 0 the results come from rules alone, so a wrong answer
   * that looks right can count as successful. Null when not read.
   */
  modelChecked: number | null;
  notes: EconomicsNote[];
}

export const NO_INTENT_LABEL = "No intent";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The whole report from what the loader read (pure). */
export function taskEconomicsReport(input: {
  windowDays: number;
  from: Date;
  to: Date;
  groups: readonly TaskGroup[];
  previousGroups: readonly TaskGroup[];
  intentTasks: readonly IntentTask[];
  intentOf: ReadonlyMap<string, { id: string; label: string }>;
  capped: boolean;
  minTasks: number;
  /** Tool calls of the window's tasks by stored result; left out, no average of them. */
  toolCalls?: ReadonlyMap<string, number>;
  sessions?: SessionCoverage | null;
  modelChecked?: number | null;
}): TaskEconomicsReport {
  const totals = taskEconomics(input.groups);
  const before = taskEconomics(input.previousGroups);
  const change = economicsChange(totals, before, input.minTasks);

  const byDay = new Map<string, TaskGroup[]>();
  for (const group of input.groups) byDay.set(group.day, [...(byDay.get(group.day) ?? []), group]);
  const days = windowDaysOf(input.from, input.to).map((day) => ({
    day,
    ...taskEconomics(byDay.get(day) ?? []),
  }));

  const byIntent = new Map<string, { id: string | null; label: string; groups: TaskGroup[] }>();
  for (const task of input.intentTasks) {
    if (!taskFilterOf(task)) continue;
    const intent = input.intentOf.get(task.taskId);
    const key = intent?.id ?? "";
    const entry = byIntent.get(key) ?? {
      id: intent?.id ?? null,
      label: intent?.label ?? NO_INTENT_LABEL,
      groups: [],
    };
    const priced = task.priced === true;
    entry.groups.push({
      day: "",
      result: task.result,
      tasks: 1,
      pricedTasks: priced ? 1 : 0,
      costUsd: priced ? (task.costUsd ?? 0) : 0,
    });
    byIntent.set(key, entry);
  }
  const intents = [...byIntent.values()]
    .map(({ id, label, groups }) => ({ id, label, ...taskEconomics(groups) }))
    .sort((a, b) => b.traffic - a.traffic || a.label.localeCompare(b.label));

  const notes: EconomicsNote[] = [];
  if (totals.unknown > 0)
    notes.push({
      kind: "unknown_left_out",
      text: `${plural(totals.unknown, "task")} with no result left out of every number.`,
    });
  const unpriced = totals.traffic - totals.pricedTasks;
  if (unpriced > 0)
    notes.push({
      kind: "unpriced_left_out",
      text: `${plural(unpriced, "task")} with a model call that has no price left out of the cost per successful task.`,
    });
  if (input.capped)
    notes.push({
      kind: "intents_capped",
      text: "More tasks than the intent split reads: the intents cover the newest tasks only.",
    });
  const sessions = input.sessions && input.sessions.seen > 0 ? input.sessions : null;
  const without = sessions ? sessions.seen - sessions.withResult : 0;
  if (without > 0)
    notes.push({
      kind: "sessions_without_result",
      text: `${plural(without, "session")} of ${sessions?.seen} with no task result, in none of these numbers.`,
    });
  const modelChecked = input.modelChecked ?? null;
  if (modelChecked === 0 && totals.traffic > 0)
    notes.push({
      kind: "answers_not_checked",
      text: "No model checked the answers: a wrong answer that looks right can count as successful.",
    });
  if (!change)
    notes.push({
      kind: "no_comparison",
      text: `No comparison with the previous window: each window needs at least ${plural(input.minTasks, "task")}.`,
    });

  return {
    windowDays: input.windowDays,
    from: input.from,
    to: input.to,
    totals,
    previous: change ? before : null,
    change,
    averages: statusAverages(input.groups, input.toolCalls ?? new Map()),
    days,
    intents,
    capped: input.capped,
    sessions,
    modelChecked,
    notes,
  };
}

import type { ProblemGroup } from "@/lib/readings/trace-problems/groups";
import { sessionTitle } from "@/lib/views/health/grouped-issues";
import type { MissingAbilityRow } from "@/lib/views/health/missing-abilities/model";
import type { IssueRow } from "@/lib/views/health/session-issues/page-model";
import type { TaskExample } from "@/lib/views/traces/sentiment/overview";
import { type TaskExampleView, taskExampleView } from "@/lib/views/traces/sentiment/page-links";
import { type IssueGain, issueGain, type MeasuredTasks } from "./gain";
import type { TaskIssuesReport } from "./load";
import { hurtsTasks } from "./model";

/**
 * The matched tasks as Agent health's list shows them, plain data for the
 * client. An issue is a row of its own only with a fix, as every other session
 * issue of the list; Root cause analysis names the rest too, and a link opens
 * them. Pure.
 */

/** One issue with what it does to the window's tasks. */
export interface TaskIssueRow {
  /** The issue's id, and its `?peek=`. */
  id: string;
  kind: string;
  group: ProblemGroup;
  title: string;
  sessions: number;
  /** Tasks not completed because of it. */
  failed: number;
  /** Tasks completed after friction because of it. */
  slowed: number;
  /** Tasks it was seen in that have another main issue, or none. */
  also: number;
  failedShare: number;
  slowedShare: number;
  /** What a fix can gain at most; null when there is nothing to say. */
  gain: IssueGain | null;
  /** What its shipped fix changed: shown in place of `gain`. */
  measured: MeasuredTasks | null;
  /** The newest tasks it failed and slowed down, each opening in Traces. */
  tasks: { failed: readonly TaskExampleView[]; slowed: readonly TaskExampleView[] };
  /** Set for a missing ability: the newest tasks the agent refused. */
  refused?: readonly TaskExampleView[];
  /** Set for a session issue: what its panel shows. */
  issue: IssueRow | null;
  /** Set for a missing ability. */
  ability: MissingAbilityRow | null;
}

/** By session issue id: the row of Agent health's list that tells the same problem, and as which of its members. */
export type IssueHomes = Readonly<Record<string, { row: string; signal: string }>>;

export interface TaskIssuesView {
  projectId: string;
  windowDays: number;
  /** Issues that failed or slowed down a task, or are a missing ability, have a fix and have no home, most failed tasks first. */
  rows: readonly TaskIssueRow[];
  /** The other issues: not rows of their own, and a link still opens them. */
  others: readonly TaskIssueRow[];
  /** By the key of a listed row: the tasks its issues hurt, read together. */
  folded: Readonly<Record<string, TaskIssueRow>>;
  /** The listed row a link to an issue opens: only where it is that row's one issue. */
  opens: IssueHomes;
  failed: number;
  slowed: number;
  /** The failed and slowed-down tasks no listed issue explains. */
  none: TaskIssuesReport["counts"]["none"];
  partial: boolean;
}

const TEMPLATE_CHARS = 60;
const cut = (text: string): string =>
  text.length > TEMPLATE_CHARS ? `${text.slice(0, TEMPLATE_CHARS - 1).trimEnd()}…` : text;

/**
 * What every issue of the report is called, by id. Two errors of one tool can
 * have the same name: then each says its message too, with ids and numbers
 * already taken out, where the reader may read captured text.
 */
export function issueTitles(
  report: Pick<TaskIssuesReport, "issues" | "abilities" | "mayRead">,
): Map<string, string> {
  const names = report.issues.map(sessionTitle);
  return new Map([
    ...report.issues.map((issue, index): [string, string] => {
      const name = names[index] ?? issue.id;
      const same = names.filter((other) => other === name).length > 1;
      const template = report.mayRead && same ? issue.error?.template : undefined;
      return [issue.id, template ? `${name}: ${cut(template)}` : name];
    }),
    ...report.abilities.rows.map((row): [string, string] => [row.id, row.title]),
  ]);
}

export function taskIssuesView(
  report: TaskIssuesReport,
  homes: IssueHomes = {},
  /** Each issue's open fix on Fixes, by issue id: the gate to a row. */
  fixes: Readonly<Record<string, unknown>> = {},
): TaskIssuesView {
  const { counts } = report;
  const titles = issueTitles(report);
  const rowOf = (
    one: { id: string; kind: string; group: ProblemGroup; sessions: number },
    of: Pick<TaskIssueRow, "issue" | "ability">,
    // The issues the row stands for: a task has one main issue, so their tasks add up.
    ids: readonly string[] = [one.id],
  ): TaskIssueRow => {
    const own = ids.flatMap((id) => counts.issues.get(id) ?? []);
    const sum = (read: (each: (typeof own)[number]) => number) =>
      own.reduce((total, each) => total + read(each), 0);
    const failed = sum((each) => each.failed.length);
    const slowed = sum((each) => each.slowed.length);
    const hurts = failed + slowed > 0;
    const tasksOf = (read: "failed" | "slowed") => {
      const lists = ids.map((id) => report.examples.get(id)?.[read] ?? []);
      const newest = Math.max(0, ...lists.map((list) => list.length));
      return lists
        .flat()
        .sort((a, b) => b.endedAt.localeCompare(a.endedAt))
        .slice(0, newest)
        .map((example: TaskExample) => taskExampleView(report.projectId, example));
    };
    return {
      id: one.id,
      kind: one.kind,
      group: one.group,
      title: titles.get(one.id) ?? one.id,
      sessions: one.sessions,
      failed,
      slowed,
      also: sum((each) => each.also),
      failedShare: sum((each) => each.failedShare),
      slowedShare: sum((each) => each.slowedShare),
      gain: hurts ? issueGain(report.tasks, report.matched, new Set(ids)) : null,
      // Two fixes shipped at two times have no one before and after.
      measured: (hurts && ids.length === 1 && report.measured.get(ids[0] as string)) || null,
      tasks: { failed: tasksOf("failed"), slowed: tasksOf("slowed") },
      ...of,
    };
  };
  const all = [
    ...report.abilities.rows.map((ability) => ({
      ...rowOf(ability, { issue: null, ability }),
      refused: (report.examples.get(ability.id)?.refused ?? []).map((example) =>
        taskExampleView(report.projectId, example),
      ),
    })),
    ...report.issues.map((issue) => rowOf(issue, { issue, ability: null })),
  ];
  const isRow = (row: TaskIssueRow) =>
    (hurtsTasks(row) || row.ability !== null) && !homes[row.id] && fixes[row.id] !== undefined;
  const byHome = Map.groupBy(
    report.issues.filter((issue) => homes[issue.id]),
    (issue) => homes[issue.id]?.row as string,
  );
  const folded = [...byHome].flatMap(([key, [first, ...rest]]) => {
    if (!first) return [];
    const ids = [first, ...rest].map(({ id }) => id);
    const row = rowOf(first, { issue: null, ability: null }, ids);
    return hurtsTasks(row) ? [[key, { ...row, id: key }] as const] : [];
  });
  return {
    projectId: report.projectId,
    windowDays: report.windowDays,
    rows: all
      .filter(isRow)
      .sort(
        (a, b) =>
          b.failed - a.failed ||
          b.slowed - a.slowed ||
          b.sessions - a.sessions ||
          a.title.localeCompare(b.title),
      ),
    others: all.filter((row) => !isRow(row)),
    folded: Object.fromEntries(folded),
    opens: Object.fromEntries(
      Object.entries(homes).filter(([, home]) => byHome.get(home.row)?.length === 1),
    ),
    failed: counts.failed,
    slowed: counts.slowed,
    none: counts.none,
    partial: report.partial,
  };
}

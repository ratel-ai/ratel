import type { ProblemGroup } from "@/lib/readings/trace-problems/groups";
import { sessionTitle } from "@/lib/views/health/grouped-issues";
import type { MissingAbilityRow } from "@/lib/views/health/missing-abilities/model";
import type { IssueRow } from "@/lib/views/health/session-issues/page-model";
import type { TaskExample } from "@/lib/views/traces/sentiment/overview";
import { type TaskExampleView, taskExampleView } from "@/lib/views/traces/sentiment/page-links";
import { gainText, issueGain, measuredText } from "./gain";
import type { TaskIssuesReport } from "./load";
import { hurtsTasks } from "./model";

/**
 * The matched tasks as Agent health's list shows them: one row per issue that
 * failed or slowed down a task, plain data for the client. Pure.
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
  /** What a fix can gain at most, in one sentence; null when there is nothing to say. */
  gain: string | null;
  /** What its shipped fix changed: shown in place of `gain`. */
  measured: string | null;
  /** The newest tasks it failed and slowed down, each opening in Traces. */
  tasks: { failed: readonly TaskExampleView[]; slowed: readonly TaskExampleView[] };
  /** Set for a session issue: what its panel shows. */
  issue: IssueRow | null;
  /** Set for a missing ability. */
  ability: MissingAbilityRow | null;
}

export interface TaskIssuesView {
  projectId: string;
  windowDays: number;
  /** Issues that failed or slowed down a task, most failed tasks first. */
  rows: readonly TaskIssueRow[];
  /** The other issues of the list: not rows here, and a link still opens their panel. */
  others: readonly TaskIssueRow[];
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

export function taskIssuesView(report: TaskIssuesReport): TaskIssuesView {
  const { counts } = report;
  const titles = issueTitles(report);
  const rowOf = (
    one: { id: string; kind: string; group: ProblemGroup; sessions: number },
    of: Pick<TaskIssueRow, "issue" | "ability">,
  ): TaskIssueRow => {
    const own = counts.issues.get(one.id);
    const hurts = (own?.failed.length ?? 0) + (own?.slowed.length ?? 0) > 0;
    const gain = hurts ? issueGain(report.tasks, report.matched, new Set([one.id])) : null;
    const measured = hurts ? report.measured.get(one.id) : undefined;
    const examples = report.examples.get(one.id);
    const linked = (list: readonly TaskExample[] = []) =>
      list.map((example) => taskExampleView(report.projectId, example));
    return {
      id: one.id,
      kind: one.kind,
      group: one.group,
      title: titles.get(one.id) ?? one.id,
      sessions: one.sessions,
      failed: own?.failed.length ?? 0,
      slowed: own?.slowed.length ?? 0,
      also: own?.also ?? 0,
      failedShare: own?.failedShare ?? 0,
      slowedShare: own?.slowedShare ?? 0,
      gain: gain ? gainText(gain) : null,
      measured: measured ? measuredText(measured) : null,
      tasks: { failed: linked(examples?.failed), slowed: linked(examples?.slowed) },
      ...of,
    };
  };
  const all = [
    ...report.abilities.rows.map((ability) => rowOf(ability, { issue: null, ability })),
    ...report.issues.map((issue) => rowOf(issue, { issue, ability: null })),
  ];
  return {
    projectId: report.projectId,
    windowDays: report.windowDays,
    rows: all
      .filter(hurtsTasks)
      .sort((a, b) => b.failed - a.failed || b.slowed - a.slowed || a.title.localeCompare(b.title)),
    others: all.filter((row) => !hurtsTasks(row)),
    failed: counts.failed,
    slowed: counts.slowed,
    none: counts.none,
    partial: report.partial,
  };
}

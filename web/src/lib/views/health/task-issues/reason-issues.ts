import { shortAbilityTitle } from "@/lib/views/health/missing-abilities/model";
import { healthPeekHref } from "@/lib/views/health/session-issues/paths";
import { type ReasonGroup, ROW_EXAMPLES } from "@/lib/views/traces/sentiment/overview";
import type { TaskIssuesReport } from "./load";
import type { NoIssueReason } from "./model";
import type { RootCauseIssue } from "./root-cause-issues";
import { issueTitles } from "./view";

/**
 * Root cause analysis on Agent health: each reason with the issues of the Issues list that
 * explain it. The list says what to fix, the reasons say why tasks fail, and an issue is told in
 * one place only: a reason names it as the list does and opens the list's own panel.
 */

/** A reason's issues, most tasks first, and its tasks that no issue explains. */
export interface ReasonIssues {
  issues: readonly RootCauseIssue[];
  /** Tasks in no listed issue. With `issues`, they add up to the reason's tasks. */
  rest: number;
  /** The newest of them, at most `ROW_EXAMPLES`. */
  restTaskIds: readonly string[];
  /** Why no issue explains them, most tasks first; adds up to `rest`. */
  restWhy: readonly { why: NoIssueReason; tasks: number }[];
}

/** By reason (`ReasonGroup.key`). */
export type IssuesByReason = Readonly<Record<string, ReasonIssues>>;

/** By session issue id: the listed row that already tells it, as the list names and opens it. */
export type ListedRows = Readonly<Record<string, { peek: string; title: string }>>;

/** Each reason's tasks by the listed row their main issue stands in: a task counts once. Pure. */
export function reasonIssues(
  groups: readonly (Pick<ReasonGroup, "key" | "taskIds"> & {
    rows: readonly Pick<ReasonGroup["rows"][number], "examples">[];
  })[],
  report: Pick<
    TaskIssuesReport,
    "projectId" | "windowDays" | "matched" | "issues" | "abilities" | "mayRead"
  >,
  listed: ListedRows = {},
): IssuesByReason {
  const titles = issueTitles(report);
  const abilities = new Map(report.abilities.rows.map((row) => [row.id, shortAbilityTitle(row)]));
  const rowOf = (taskId: string): { id: string; title: string } | null => {
    const main = report.matched.get(taskId)?.main;
    if (!main) return null;
    const home = listed[main];
    if (home) return { id: home.peek, title: home.title };
    const title = abilities.get(main) ?? titles.get(main);
    return title === undefined ? null : { id: main, title };
  };
  return Object.fromEntries(
    groups.map((group) => {
      const counts = new Map<string, { title: string; tasks: number }>();
      const rest = new Set<string>();
      const whys = new Map<NoIssueReason, number>();
      for (const taskId of group.taskIds) {
        const row = rowOf(taskId);
        if (!row) {
          const why = report.matched.get(taskId)?.why ?? "no_failed_call";
          rest.add(taskId);
          whys.set(why, (whys.get(why) ?? 0) + 1);
        } else
          counts.set(row.id, { title: row.title, tasks: (counts.get(row.id)?.tasks ?? 0) + 1 });
      }
      const newest = group.rows
        .flatMap((row) => row.examples)
        .filter((example) => rest.has(example.taskId))
        .sort((a, b) => b.endedAt.localeCompare(a.endedAt));
      return [
        group.key,
        {
          issues: [...counts]
            .map(([id, { title, tasks }]) => ({
              id,
              title,
              tasks,
              href: healthPeekHref(report.projectId, report.windowDays, id),
            }))
            .sort((a, b) => b.tasks - a.tasks || a.title.localeCompare(b.title)),
          rest: rest.size,
          restTaskIds: [...new Set(newest.map((example) => example.taskId))].slice(0, ROW_EXAMPLES),
          restWhy: [...whys]
            .map(([why, tasks]) => ({ why, tasks }))
            .sort((a, b) => b.tasks - a.tasks),
        },
      ];
    }),
  );
}

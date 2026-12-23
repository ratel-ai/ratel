import { isFusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import { MISSING_ABILITY_KIND } from "@/lib/views/health/missing-abilities/model";
import { healthPeekHref } from "@/lib/views/health/session-issues/paths";
import type { ReasonGroup, ReasonRow } from "@/lib/views/traces/sentiment/overview";
import { rootCauseKey } from "@/lib/views/traces/sentiment/page-links";
import { CAUSE_ISSUES } from "./cause-issues";
import type { TaskIssuesReport } from "./load";
import { issueTitles } from "./view";

/** An issue a root cause opens: how many of the cause's tasks it is the main issue of. */
export interface RootCauseIssue {
  id: string;
  title: string;
  tasks: number;
  /** Agent health on the same window, with the issue's panel open. */
  href: string;
}

/** By root cause (`rootCauseKey`): its issues, most tasks first. A cause with none is absent. */
export type RootCauseIssues = Readonly<Record<string, readonly RootCauseIssue[]>>;

/**
 * The issues behind each root cause: the main issues of its own tasks. A task
 * can be under two causes (two tools failed in it), so a cause names only the
 * issues about its own tool or its own silent cause. Every issue is one the
 * list shows, so no link is dead. Pure.
 */
export function rootCauseIssues(
  groups: readonly (Pick<ReasonGroup, "key"> & {
    rows: readonly Pick<ReasonRow, "key" | "cause" | "tool" | "taskIds">[];
  })[],
  report: Pick<
    TaskIssuesReport,
    "projectId" | "windowDays" | "matched" | "issues" | "abilities" | "mayRead"
  >,
): RootCauseIssues {
  const titles = issueTitles(report);
  const listed = new Map(report.issues.map((issue) => [issue.id, issue]));
  const about = (row: Pick<ReasonRow, "cause" | "tool">, id: string): boolean => {
    const own = isFusionCause(row.cause) ? CAUSE_ISSUES[row.cause] : null;
    const issue = listed.get(id);
    if (!issue) return own === MISSING_ABILITY_KIND;
    if (row.tool !== null && issue.toolIds.includes(row.tool)) return true;
    return Array.isArray(own) && own.includes(issue.kind);
  };
  const out: Record<string, readonly RootCauseIssue[]> = {};
  for (const group of groups)
    for (const row of group.rows) {
      const counts = new Map<string, number>();
      for (const taskId of row.taskIds) {
        const main = report.matched.get(taskId)?.main;
        if (main && titles.has(main) && about(row, main))
          counts.set(main, (counts.get(main) ?? 0) + 1);
      }
      if (counts.size === 0) continue;
      out[rootCauseKey(group, row)] = [...counts]
        .map(([id, tasks]) => ({
          id,
          title: titles.get(id) ?? id,
          tasks,
          href: healthPeekHref(report.projectId, report.windowDays, id),
        }))
        .sort((a, b) => b.tasks - a.tasks || a.title.localeCompare(b.title));
    }
  return out;
}

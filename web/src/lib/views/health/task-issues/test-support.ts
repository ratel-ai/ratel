import type { IssueRow } from "@/lib/views/health/session-issues/page-model";
import type { PageTask } from "@/lib/views/traces/sentiment/page-model";
import type { TaskIssuesReport } from "./load";
import { countTaskIssues } from "./model";

/** A matched window for tests: so many tasks of each result under each issue. */

export interface TasksOf {
  /** The main issue; null for none. */
  issue: string | null;
  result: "completed" | "completed_after_friction" | "not_completed" | "unknown";
  count: number;
  /** Null when the tasks have no price. */
  costUsd?: number | null;
}

export const TEST_PROJECT = "11111111-1111-4111-8111-111111111111";

const ability = (id: string) => id.startsWith("missing_ability:");

export function taskIssuesReportOf(
  groups: readonly TasksOf[],
  over: Partial<TaskIssuesReport> = {},
): TaskIssuesReport {
  const tasks = groups.flatMap(({ result, count, costUsd = 0.02 }, group) =>
    Array.from({ length: count }, (_, n) => ({
      taskId: `t${group}-${n}`,
      sessionId: `s${group}-${n}`,
      turnIds: [`t${group}-${n}`],
      startedAt: new Date(Date.UTC(2026, 8, 1, 0, n)),
      endedAt: new Date(Date.UTC(2026, 8, 1, 1, n)),
      result,
      priced: costUsd !== null,
      storedCostUsd: costUsd,
    })),
  ) as unknown as PageTask[];
  const matched = new Map(
    groups.flatMap(({ issue, count }, group) =>
      Array.from(
        { length: count },
        // A missing ability fails no task, so it is no task's main issue.
        (_, n) =>
          [
            `t${group}-${n}`,
            { main: issue && !ability(issue) ? issue : null, also: [] as string[] },
          ] as const,
      ),
    ),
  );
  const ids = [...new Set(groups.flatMap(({ issue }) => issue ?? []))];
  return {
    projectId: TEST_PROJECT,
    windowDays: 30,
    tasks,
    matched,
    counts: countTaskIssues(tasks, matched),
    issues: ids
      .filter((id) => !ability(id))
      .map((id) => {
        const [kind, subjectKey = ""] = id.split(":");
        const toolIds = [subjectKey.split("|")[0]];
        return { id, kind, subjectKey, toolIds, group: "errors", sessions: 5, metrics: {} };
      }) as unknown as IssueRow[],
    abilities: {
      rows: ids.filter(ability).map((id) => ({
        id,
        kind: "missing_ability" as const,
        group: "tools" as const,
        title: `People ask for ${id.slice("missing_ability:".length)}`,
        ability: id.slice("missing_ability:".length),
        withheld: false,
        other: false,
        tasks: 6,
        sessions: 6,
        lastSeenAt: "2026-09-01T00:00:00.000Z",
        hasFix: true,
        suggestion: { what: "Add it.", steps: [], rule: "", watch: "", basis: "kind" as const },
      })),
      belowMinimum: { tasks: 0, abilities: 0 },
      tasks: ids.filter(ability).length * 6,
      partial: false,
    },
    examples: new Map(),
    measured: new Map(),
    mayRead: true,
    partial: false,
    ...over,
  };
}

import { getDb } from "@/lib/platform/db/client";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import {
  abilityIssuesOf,
  loadAbilityGroups,
  missingAbilitiesView,
} from "@/lib/views/health/missing-abilities/load";
import type { MissingAbilities } from "@/lib/views/health/missing-abilities/model";
import type { IssueRow, ProblemsPageModel } from "@/lib/views/health/session-issues/page-model";
import type { PageTask } from "@/lib/views/traces/sentiment/page-model";
import { loadPageTasks, type PageDb } from "@/lib/views/traces/sentiment/page-queries";
import { countTaskIssues, matchTaskIssues, type TaskIssue, type TaskIssueCounts } from "./model";

/**
 * The window's tasks and its issues, matched (`model.ts`). The issues are the
 * ones the list read already holds, with where they happened: the events are
 * not read again, and no issue is named that the list does not show. The tasks
 * are the ones Root cause analysis counts. Nothing is stored.
 */

const DAY_MS = 86_400_000;

/** What every surface builds its numbers and links from. Server only: it holds every task. */
export interface TaskIssuesReport {
  projectId: string;
  windowDays: WindowDays;
  /** The window's tasks, newest first. */
  tasks: readonly PageTask[];
  matched: ReadonlyMap<string, TaskIssue>;
  counts: TaskIssueCounts;
  /** The session issues of the list. */
  issues: readonly IssueRow[];
  abilities: MissingAbilities;
  /** Whether the reader may read captured text. */
  mayRead: boolean;
  /** The events, the tasks or the replies were cut at a limit: every number is of the newest part. */
  partial: boolean;
}

export interface TaskIssuesRequest {
  projectId: string;
  windowDays: WindowDays;
  /** The list's own read, made with `whereabouts` over the same window. */
  page: Pick<ProblemsPageModel, "list" | "capped" | "whereabouts">;
  /** Whether the reader may read captured text: a missing ability's name comes from a reply. */
  mayRead: boolean;
  now?: Date;
  db?: PageDb;
}

/** The tasks matched to the list's issues. Throws when the tasks can't be read. */
export async function loadTaskIssues(request: TaskIssuesRequest): Promise<TaskIssuesReport> {
  const { projectId, windowDays, page, mayRead } = request;
  const db = request.db ?? getDb();
  const to = request.now ?? new Date();
  const window = { from: new Date(to.getTime() - windowDays * DAY_MS), to };
  const { tasks, capped } = await loadPageTasks(projectId, window, db);
  const read = await loadAbilityGroups({ projectId, tasks, db });
  const issues = page.list.rows;
  const matched = matchTaskIssues({
    tasks,
    issues,
    whereabouts: page.whereabouts ?? { occurrences: [], failedCalls: [] },
    abilityOf: abilityIssuesOf(projectId, read.grouped),
  });
  return {
    projectId,
    windowDays,
    tasks,
    matched,
    counts: countTaskIssues(tasks, matched),
    issues,
    mayRead,
    abilities: missingAbilitiesView(
      projectId,
      { ...read, partial: read.partial || capped },
      { windowDays, mayRead },
    ),
    partial: capped || read.partial || page.capped !== null || page.whereabouts === undefined,
  };
}

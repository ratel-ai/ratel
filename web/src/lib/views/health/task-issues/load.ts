import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { DEFAULT_PROBLEM_THRESHOLDS } from "@/lib/readings/trace-problems/thresholds";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import { coveredAbilities } from "@/lib/views/fix-drafts/store";
import { ABILITY_FIX_DAYS, abilityFixId } from "@/lib/views/fixes/ability-fixes";
import {
  abilityIssueId,
  loadAbilityGroups,
  missingAbilitiesView,
} from "@/lib/views/health/missing-abilities/load";
import type { MissingAbilities } from "@/lib/views/health/missing-abilities/model";
import type { IssueRow, ProblemsPageModel } from "@/lib/views/health/session-issues/page-model";
import { readArchivedIssueKeys } from "@/lib/views/health/session-issues/stored";
import type { PageTask } from "@/lib/views/traces/sentiment/page-model";
import { loadPageTasks, type PageDb } from "@/lib/views/traces/sentiment/page-queries";
import { type IssueTaskExamples, loadIssueExamples, loadMeasured } from "./examples";
import type { MeasuredTasks } from "./gain";
import {
  countTaskIssues,
  matchTaskIssues,
  provenByTasks,
  type TaskIssue,
  type TaskIssueCounts,
} from "./model";

/**
 * The window's tasks and its issues, matched (`model.ts`). The issues are the
 * ones the list read already holds, with where they happened: the events are
 * not read again. An error the list left out as unclear or small is named once
 * tasks prove it; it is a row only with a fix (`view.ts`). The tasks
 * are the ones Root cause analysis counts. Nothing is stored.
 */

const logger = getLogger("health/task-issues");
const DAY_MS = 86_400_000;

const warned =
  <T>(projectId: string, fallback: T) =>
  (err: unknown): T => {
    logger.warn({ err, project_id: projectId }, "an issue's task details are unreadable");
    return fallback;
  };

/** What every surface builds its numbers and links from. Server only: it holds every task. */
export interface TaskIssuesReport {
  projectId: string;
  windowDays: WindowDays;
  /** The window's tasks, newest first. */
  tasks: readonly PageTask[];
  matched: ReadonlyMap<string, TaskIssue>;
  counts: TaskIssueCounts;
  /** The session issues of the list, and the errors it left out that tasks prove. */
  issues: readonly IssueRow[];
  abilities: MissingAbilities;
  /** By issue id: the newest tasks it failed and slowed down; empty when they were not asked for. */
  examples: ReadonlyMap<string, IssueTaskExamples>;
  /** By issue id: its failed tasks before its fix was marked applied, and since. */
  measured: ReadonlyMap<string, MeasuredTasks>;
  /** Whether the reader may read captured text. */
  mayRead: boolean;
  /** The events, the tasks or the replies were cut at a limit: every number is of the newest part. */
  partial: boolean;
}

export interface TaskIssuesRequest {
  projectId: string;
  windowDays: WindowDays;
  /** The list's own read, made with `whereabouts` over the same window. */
  page: Pick<ProblemsPageModel, "list" | "capped" | "whereabouts" | "unlisted">;
  /** Whether the reader may read captured text: a missing ability's name comes from a reply. */
  mayRead: boolean;
  /** Read each issue's newest tasks for its panel, with their first requests where `mayRead`. */
  withExamples?: boolean;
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
  const minSessions = DEFAULT_PROBLEM_THRESHOLDS.minIssueSessions;
  const match = (unlisted: readonly IssueRow[]) =>
    matchTaskIssues({
      tasks,
      issues: page.list.rows,
      unlisted,
      minSessions,
      whereabouts: page.whereabouts ?? { occurrences: [], failedCalls: [] },
    });
  const candidates = page.unlisted ?? [];
  const tried = match(candidates);
  const proven = provenByTasks(candidates, tasks, tried, minSessions);
  const matched = proven.length === candidates.length ? tried : match(proven);
  const issues = [...page.list.rows, ...proven];
  const counts = countTaskIssues(tasks, matched);
  // Each only adds to the panel: one that can't be read leaves the numbers as they are.
  const [examples, measured, archivedFixes, covered] = await Promise.all([
    request.withExamples
      ? loadIssueExamples({
          projectId,
          tasks,
          counts,
          refused: new Map(
            read.grouped.groups.map((group) => [
              abilityIssueId(projectId, group.key),
              group.tasks.map((task) => task.taskId),
            ]),
          ),
          mayRead,
          db,
        }).catch(warned(projectId, new Map<string, IssueTaskExamples>()))
      : new Map<string, IssueTaskExamples>(),
    loadMeasured({ projectId, tasks, matched, window, db }).catch(
      warned(projectId, new Map<string, MeasuredTasks>()),
    ),
    read.grouped.groups.length > 0
      ? readArchivedIssueKeys(projectId, db).catch(warned(projectId, new Map<string, string>()))
      : new Map<string, string>(),
    read.grouped.groups.length > 0
      ? coveredAbilities(projectId, db).catch(warned(projectId, new Map<string, Date>()))
      : new Map<string, Date>(),
  ]);
  return {
    projectId,
    windowDays,
    tasks,
    matched,
    counts,
    issues,
    examples,
    measured,
    mayRead,
    abilities: missingAbilitiesView(
      projectId,
      { ...read, partial: read.partial || capped },
      {
        windowDays,
        mayRead,
        archived: archivedFixes,
        coveredAt: (id) => covered.get(abilityFixId(id)),
        recent: {
          since: new Date(to.getTime() - ABILITY_FIX_DAYS * DAY_MS),
          minSessions,
        },
      },
    ),
    partial: capped || read.partial || page.capped !== null || page.whereabouts === undefined,
  };
}

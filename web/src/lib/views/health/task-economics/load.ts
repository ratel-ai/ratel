import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import { getDb } from "@/lib/platform/db/client";
import { traceTaskOutcomes } from "@/lib/readings/trace-signals/schema";
import {
  type IntentTask,
  type TaskEconomicsReport,
  type TaskGroup,
  taskEconomicsReport,
} from "@/lib/views/health/task-economics/model";
import { TASK_FILTERS } from "@/lib/views/traces/sentiment/page-paths";
import {
  loadTurnIntents,
  MAX_PAGE_TASKS,
  type PageDb,
} from "@/lib/views/traces/sentiment/page-queries";

/**
 * The one loader of task economics: every surface (Agent health, the
 * Overview, MCP `get_task_economics`) reads this, so the numbers never
 * disagree. Tasks belong to the window they ended in, as on task completion
 * (`root-causes/completion-card.ts`): `[now - windowDays, now)`.
 */

const DAY_MS = 86_400_000;

/** Tasks by UTC day and stored result, with the priced count and the priced spend, summed in SQL. */
async function loadTaskGroups(
  projectId: string,
  from: Date,
  to: Date,
  db: PageDb,
): Promise<TaskGroup[]> {
  const day = sql<string>`to_char(${traceTaskOutcomes.endedAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  return db
    .select({
      day,
      result: traceTaskOutcomes.result,
      tasks: sql<number>`count(*)::int`.mapWith(Number),
      pricedTasks:
        sql<number>`(count(*) filter (where ${traceTaskOutcomes.priced} is true))::int`.mapWith(
          Number,
        ),
      costUsd:
        sql<number>`coalesce(sum(${traceTaskOutcomes.costUsd}) filter (where ${traceTaskOutcomes.priced} is true), 0)::float8`.mapWith(
          Number,
        ),
    })
    .from(traceTaskOutcomes)
    .where(
      and(
        eq(traceTaskOutcomes.projectId, projectId),
        gte(traceTaskOutcomes.endedAt, from),
        lt(traceTaskOutcomes.endedAt, to),
      ),
    )
    .groupBy(day, traceTaskOutcomes.result);
}

/** The window's tasks with a result, newest first, at most `max`. */
async function loadIntentTasks(
  projectId: string,
  from: Date,
  to: Date,
  db: PageDb,
  max: number,
): Promise<{ tasks: IntentTask[]; capped: boolean }> {
  const rows = await db
    .select({
      taskId: traceTaskOutcomes.taskId,
      result: traceTaskOutcomes.result,
      priced: traceTaskOutcomes.priced,
      costUsd: traceTaskOutcomes.costUsd,
    })
    .from(traceTaskOutcomes)
    .where(
      and(
        eq(traceTaskOutcomes.projectId, projectId),
        gte(traceTaskOutcomes.endedAt, from),
        lt(traceTaskOutcomes.endedAt, to),
        inArray(traceTaskOutcomes.result, [...TASK_FILTERS]),
      ),
    )
    .orderBy(desc(traceTaskOutcomes.endedAt), desc(traceTaskOutcomes.taskId))
    .limit(max + 1);
  return { tasks: rows.slice(0, max), capped: rows.length > max };
}

export interface TaskEconomicsOptions {
  db?: PageDb;
  now?: Date;
  /** Both windows need this many tasks to be compared; default `traceOutcomes.minSessions`. */
  minTasks?: number;
  /** Tasks the intent split reads at most; default `MAX_PAGE_TASKS`. */
  maxTasks?: number;
}

export async function loadTaskEconomics(
  projectId: string,
  windowDays: number,
  options: TaskEconomicsOptions = {},
): Promise<TaskEconomicsReport> {
  const db = options.db ?? getDb();
  const to = options.now ?? new Date();
  const from = new Date(to.getTime() - windowDays * DAY_MS);
  const before = new Date(from.getTime() - windowDays * DAY_MS);
  const [groups, previousGroups, { tasks, capped }] = await Promise.all([
    loadTaskGroups(projectId, from, to, db),
    loadTaskGroups(projectId, before, from, db),
    loadIntentTasks(projectId, from, to, db, options.maxTasks ?? MAX_PAGE_TASKS),
  ]);
  // A task's id is its first turn's id: the intent of what the person first asked.
  const intentOf = await loadTurnIntents(
    projectId,
    tasks.map((task) => task.taskId),
    db,
  );
  return taskEconomicsReport({
    windowDays,
    from,
    to,
    groups,
    previousGroups,
    intentTasks: tasks,
    intentOf,
    capped,
    minTasks: options.minTasks ?? getConfig().traceOutcomes.minSessions,
  });
}

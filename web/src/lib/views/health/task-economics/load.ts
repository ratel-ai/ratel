import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import { traceTurnSteps } from "@/lib/ledger/schema";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { traceTaskOutcomes } from "@/lib/readings/trace-signals/schema";
import {
  type IntentTask,
  type SessionCoverage,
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

/** Tool calls in the turns of the window's tasks, by stored result. */
async function loadToolCalls(
  projectId: string,
  from: Date,
  to: Date,
  db: PageDb,
): Promise<Map<string, number>> {
  const rows = await db
    .select({ result: traceTaskOutcomes.result, calls: sql<number>`count(*)::int`.mapWith(Number) })
    .from(traceTaskOutcomes)
    .innerJoin(
      traceTurnSteps,
      and(
        eq(traceTurnSteps.projectId, traceTaskOutcomes.projectId),
        sql`${traceTurnSteps.turnId} = any(${traceTaskOutcomes.turnIds})`,
        // The predicate of `trace_turn_steps_tool_calls_idx`, word for word, so the index alone answers.
        sql`${traceTurnSteps.kind} = 'invoke' and ${traceTurnSteps.targetType} = 'tool' and ${traceTurnSteps.targetId} is not null`,
      ),
    )
    .where(
      and(
        eq(traceTaskOutcomes.projectId, projectId),
        gte(traceTaskOutcomes.endedAt, from),
        lt(traceTaskOutcomes.endedAt, to),
      ),
    )
    .groupBy(traceTaskOutcomes.result);
  return new Map(rows.map((row) => [row.result, row.calls]));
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

const logger = getLogger("health/task-economics");

/** Tasks of the window with a result: their sessions, and how many a model answered about. */
async function loadResultCounts(
  projectId: string,
  from: Date,
  to: Date,
  db: PageDb,
): Promise<{ sessions: number; modelChecked: number }> {
  const [row] = await db
    .select({
      sessions: sql<number>`count(distinct ${traceTaskOutcomes.sessionId})::int`.mapWith(Number),
      modelChecked: sql<number>`count(${traceTaskOutcomes.answer})::int`.mapWith(Number),
    })
    .from(traceTaskOutcomes)
    .where(
      and(
        eq(traceTaskOutcomes.projectId, projectId),
        gte(traceTaskOutcomes.endedAt, from),
        lt(traceTaskOutcomes.endedAt, to),
        inArray(traceTaskOutcomes.result, [...TASK_FILTERS]),
      ),
    );
  return row ?? { sessions: 0, modelChecked: 0 };
}

/**
 * Every session with an event in the window, from the events themselves: a session that made no
 * turn is in no ledger table, and it is one of those to count. Null when the read fails, so the
 * numbers still show.
 */
async function loadSessionsSeen(projectId: string, from: Date, to: Date): Promise<number | null> {
  try {
    const [row] = await chRows<{ n: number }>(
      await telemetryReadClient(),
      ch`SELECT uniqExact(session_id) AS n FROM trace_events FINAL
        WHERE project_id = ${projectId} AND event_time >= ${from} AND event_time < ${to}`,
    );
    return Number(row?.n ?? 0);
  } catch (err) {
    logger.warn({ err, project_id: projectId }, "task economics sessions not counted");
    return null;
  }
}

/** A session whose task ended just after its last event of the window can make the two differ: never over 100%. */
const coverageOf = (seen: number | null, withResult: number): SessionCoverage | null =>
  seen === null ? null : { seen: Math.max(seen, withResult), withResult };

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
  const [groups, previousGroups, { tasks, capped }, results, seen, toolCalls] = await Promise.all([
    loadTaskGroups(projectId, from, to, db),
    loadTaskGroups(projectId, before, from, db),
    loadIntentTasks(projectId, from, to, db, options.maxTasks ?? MAX_PAGE_TASKS),
    loadResultCounts(projectId, from, to, db),
    loadSessionsSeen(projectId, from, to),
    loadToolCalls(projectId, from, to, db),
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
    toolCalls,
    sessions: coverageOf(seen, results.sessions),
    modelChecked: results.modelChecked,
    minTasks: options.minTasks ?? getConfig().traceOutcomes.minSessions,
  });
}

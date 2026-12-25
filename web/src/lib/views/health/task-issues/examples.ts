import { and, eq, gte, inArray, isNotNull, lt } from "drizzle-orm";
import { getConfig } from "@/config";
import { traceSessionIssues } from "@/lib/readings/session-issues/schema";
import { traceTurnOutcomes } from "@/lib/readings/trace-signals/schema";
import { abilitySubject } from "@/lib/views/fixes/ability-fixes";
import { abilityShipments } from "@/lib/views/fixes/ability-shipments";
import { MISSING_ABILITY_KIND } from "@/lib/views/health/missing-abilities/model";
import { ROW_EXAMPLES, type TaskExample } from "@/lib/views/traces/sentiment/overview";
import { ROOT_CAUSES } from "@/lib/views/traces/sentiment/page-kinds";
import type { PageTask } from "@/lib/views/traces/sentiment/page-model";
import type { PageDb, PageWindow } from "@/lib/views/traces/sentiment/page-queries";
import { cutRequest, loadTurnRequests } from "@/lib/views/traces/sentiment/task-requests";
import { type MeasuredTasks, measuredTasks } from "./gain";
import type { TaskIssue, TaskIssueCounts } from "./model";

/**
 * What an issue's panel shows of its tasks: the newest it failed and slowed
 * down, as Root cause analysis lists a task, and its failed tasks before and
 * since its fix. A task's first request is people's text: read only for the
 * tasks listed and only where the reader may read content, never stored.
 */

export interface IssueTaskExamples {
  /** Newest first, at most `ROW_EXAMPLES`. */
  failed: readonly TaskExample[];
  slowed: readonly TaskExample[];
}

const CHUNK = 500;

/** The turns with a failed call among `turnIds`. */
async function failingTurns(
  projectId: string,
  turnIds: readonly string[],
  db: PageDb,
): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < turnIds.length; i += CHUNK) {
    const rows = await db
      .select({ turnId: traceTurnOutcomes.turnId })
      .from(traceTurnOutcomes)
      .where(
        and(
          eq(traceTurnOutcomes.projectId, projectId),
          inArray(traceTurnOutcomes.turnId, turnIds.slice(i, i + CHUNK)),
          gte(traceTurnOutcomes.failedCalls, 1),
        ),
      );
    for (const row of rows) out.add(row.turnId);
  }
  return out;
}

export async function loadIssueExamples(options: {
  projectId: string;
  tasks: readonly PageTask[];
  counts: TaskIssueCounts;
  mayRead: boolean;
  db: PageDb;
}): Promise<Map<string, IssueTaskExamples>> {
  const { projectId, counts, mayRead, db } = options;
  const byId = new Map(options.tasks.map((task) => [task.taskId, task]));
  const shown = (ids: readonly string[]): PageTask[] =>
    ids.slice(0, ROW_EXAMPLES).flatMap((id) => byId.get(id) ?? []);
  const listed = [...counts.issues].map(([id, own]) => ({
    id,
    failed: shown(own.failed),
    slowed: shown(own.slowed),
  }));
  const all = listed.flatMap((one) => [...one.failed, ...one.slowed]);
  if (all.length === 0) return new Map();
  // A failed task went wrong in its last turn; one that recovered, in the last turn with a failed call.
  const recovered = listed.flatMap((one) => one.slowed).filter((task) => task.turnIds.length > 1);
  const [failing, requests] = await Promise.all([
    failingTurns(
      projectId,
      recovered.flatMap((task) => task.turnIds),
      db,
    ),
    mayRead
      ? loadTurnRequests(
          projectId,
          all.flatMap((task) => task.turnIds[0] ?? []),
          db,
        )
      : new Map<string, string>(),
  ]);
  const exampleOf = (task: PageTask): TaskExample => ({
    taskId: task.taskId,
    sessionId: task.sessionId,
    turnIds: [...task.turnIds],
    turns: task.turnIds.length,
    turnId: task.turnIds.findLast((id) => failing.has(id)) ?? task.turnIds.at(-1) ?? task.taskId,
    startedAt: task.startedAt.toISOString(),
    endedAt: task.endedAt.toISOString(),
    costUsd: task.storedCostUsd ?? null,
    tokens: task.storedTokens ?? null,
    cause: ROOT_CAUSES.find((known) => known === task.cause) ?? null,
    extraTurns: null,
    request: mayRead ? cutRequest(requests.get(task.turnIds[0] ?? "")) : null,
    requestWithheld: !mayRead,
  });
  return new Map(
    listed.map((one) => [
      one.id,
      { failed: one.failed.map(exampleOf), slowed: one.slowed.map(exampleOf) },
    ]),
  );
}

/** Failed tasks before and since the fix, for the issues whose fix was marked applied inside the window. */
export async function loadMeasured(options: {
  projectId: string;
  tasks: readonly PageTask[];
  matched: ReadonlyMap<string, TaskIssue>;
  window: PageWindow;
  db: PageDb;
}): Promise<Map<string, MeasuredTasks>> {
  const { projectId, tasks, matched, window } = options;
  const rows = await options.db
    .select({
      kind: traceSessionIssues.kind,
      subjectKey: traceSessionIssues.subjectKey,
      fixedAt: traceSessionIssues.fixedAt,
    })
    .from(traceSessionIssues)
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.status, "fixed"),
        isNotNull(traceSessionIssues.fixedAt),
        gte(traceSessionIssues.fixedAt, window.from),
        lt(traceSessionIssues.fixedAt, window.to),
      ),
    );
  // A missing ability's fix is applied when its tool ships.
  const shipped = await abilityShipments(projectId, window.from, options.db);
  const fixed = [
    ...rows.map(({ kind, subjectKey, fixedAt }) => ({ id: `${kind}:${subjectKey}`, fixedAt })),
    ...[...shipped].map(([fixId, fixedAt]) => ({
      id: `${MISSING_ABILITY_KIND}:${abilitySubject(fixId)}`,
      fixedAt,
    })),
  ];
  const minTasks = getConfig().traceOutcomes.minSessions;
  return new Map(
    fixed.flatMap(({ id, fixedAt }): [string, MeasuredTasks][] => {
      const read = fixedAt && measuredTasks(tasks, matched, id, fixedAt, minTasks);
      return read ? [[id, read]] : [];
    }),
  );
}

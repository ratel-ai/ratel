import { createHash } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { traceTurnSteps } from "@/lib/ledger/schema";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { DEFAULT_PROBLEM_THRESHOLDS } from "@/lib/readings/trace-problems/thresholds";
import {
  type MissingAbility,
  missingAbilityOf,
} from "@/lib/readings/trace-signals/outcomes/refusal-reading";
import { loadTurnReplies } from "@/lib/readings/trace-signals/outcomes/text-queries";
import { traceTurnOutcomes } from "@/lib/readings/trace-signals/schema";
import type { PageTask } from "@/lib/views/traces/sentiment/page-model";
import { loadPageTasks, type PageDb } from "@/lib/views/traces/sentiment/page-queries";
import {
  type AbilityGroups,
  groupAbilities,
  MISSING_ABILITY_KIND,
  type MissingAbilities,
  missingAbilityRows,
  OTHER_ABILITIES,
  type RefusedTask,
} from "./model";

/**
 * The abilities the window's `could_not_do` tasks say are missing. The replies
 * of the newest tasks are read in memory and dropped: only the short name each
 * gives is kept, for as long as the page is built. Nothing is stored and no
 * model is called. A read that fails leaves every task under "Other things the
 * agent cannot do", so the counts still add up.
 */

const logger = getLogger("health/missing-abilities");

/** Tasks whose reply is read at most, newest first; the older ones are counted without a name. */
export const MAX_REFUSALS_READ = 2_000;
const CHUNK = 500;
/** A turn's first steps name its trace; the reply is the trace's. */
const STEPS_PER_TURN = 5;

type RefusalTask = Pick<
  PageTask,
  "taskId" | "sessionId" | "turnIds" | "endedAt" | "result" | "reason"
>;

export const isRefusedTask = (task: Pick<PageTask, "result" | "reason">): boolean =>
  task.result === "not_completed" && task.reason === "could_not_do";

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/** The ability each task's refusing turn names, by task id. */
async function readAbilities(
  projectId: string,
  tasks: readonly RefusalTask[],
  db: PageDb,
): Promise<Map<string, MissingAbility | null>> {
  const turnIds = tasks.flatMap((task) => task.turnIds);
  const refusing = new Set<string>();
  for (const ids of chunks(turnIds)) {
    const rows = await db
      .select({ turnId: traceTurnOutcomes.turnId })
      .from(traceTurnOutcomes)
      .where(
        and(
          eq(traceTurnOutcomes.projectId, projectId),
          inArray(traceTurnOutcomes.turnId, ids),
          eq(traceTurnOutcomes.cause, "could_not_do"),
        ),
      );
    for (const row of rows) refusing.add(row.turnId);
  }
  // A task ends on the turn that refused: the last of its turns with the cause.
  const turnOf = new Map(
    tasks.flatMap((task): [string, string][] => {
      const turnId = task.turnIds.findLast((id) => refusing.has(id)) ?? task.turnIds.at(-1);
      return turnId ? [[task.taskId, turnId]] : [];
    }),
  );
  const steps = new Map<string, string[]>();
  for (const ids of chunks([...new Set(turnOf.values())])) {
    const rows = await db
      .select({ turnId: traceTurnSteps.turnId, eventId: traceTurnSteps.traceEventId })
      .from(traceTurnSteps)
      .where(and(eq(traceTurnSteps.projectId, projectId), inArray(traceTurnSteps.turnId, ids)))
      .orderBy(asc(traceTurnSteps.turnId), asc(traceTurnSteps.ordinal));
    for (const { turnId, eventId } of rows) {
      const own = steps.get(turnId) ?? [];
      if (eventId && own.length < STEPS_PER_TURN) steps.set(turnId, [...own, eventId]);
    }
  }
  const replies = await loadTurnReplies(projectId, [...steps], db);
  return new Map(
    [...turnOf].map(([taskId, turnId]) => [taskId, missingAbilityOf(replies.get(turnId))]),
  );
}

/** The refused tasks of `tasks` by ability. Never throws. */
export async function loadAbilityGroups(options: {
  projectId: string;
  /** The window's tasks, as Root cause analysis reads them. */
  tasks: readonly RefusalTask[];
  db?: PageDb;
  minSessions?: number;
  limit?: number;
}): Promise<{ grouped: AbilityGroups; partial: boolean }> {
  const { projectId } = options;
  const refused = options.tasks
    .filter(isRefusedTask)
    .sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime());
  const read = refused.slice(0, options.limit ?? MAX_REFUSALS_READ);
  let abilities = new Map<string, MissingAbility | null>();
  let failed = false;
  if (read.length > 0) {
    try {
      abilities = await readAbilities(projectId, read, options.db ?? getDb());
    } catch (err) {
      failed = true;
      logger.warn({ err, project_id: projectId }, "missing abilities replies unreadable");
    }
  }
  const grouped = groupAbilities(
    refused.map(
      ({ taskId, sessionId, endedAt }): RefusedTask => ({
        taskId,
        sessionId,
        endedAt,
        ability: abilities.get(taskId) ?? null,
      }),
    ),
    options.minSessions ?? DEFAULT_PROBLEM_THRESHOLDS.minIssueSessions,
  );
  return { grouped, partial: failed || read.length < refused.length };
}

/** The listed ability of each refused task, by task id; a task below the minimum has none. */
export function abilityIssuesOf(projectId: string, grouped: AbilityGroups): Map<string, string> {
  return new Map(
    grouped.groups.flatMap((group) => {
      const id = abilityIssueId(projectId, group.key);
      return group.tasks.map((task): [string, string] => [task.taskId, id]);
    }),
  );
}

/** An ability's issue id: stable for the project, and it says nothing of what was asked. */
export function abilityIssueId(projectId: string, key: string): string {
  const subject =
    key === OTHER_ABILITIES
      ? OTHER_ABILITIES
      : createHash("sha256").update(`${projectId}|${key}`).digest("hex").slice(0, 16);
  return `${MISSING_ABILITY_KIND}:${subject}`;
}

/** The groups as the lists show them, for a reader who may or may not read content. */
export function missingAbilitiesView(
  projectId: string,
  read: { grouped: AbilityGroups; partial: boolean },
  options: { windowDays: number; mayRead: boolean },
): MissingAbilities {
  return {
    rows: missingAbilityRows(read.grouped, {
      ...options,
      idOf: (key) => abilityIssueId(projectId, key),
    }),
    belowMinimum: read.grouped.belowMinimum,
    tasks: read.grouped.tasks,
    partial: read.partial,
  };
}

const DAY_MS = 86_400_000;

/** The window's missing abilities, on the tasks Root cause analysis reads. Throws when the tasks can't be read. */
export async function loadMissingAbilities(options: {
  projectId: string;
  windowDays: number;
  /** Whether the reader may read captured text: an ability's name comes from a reply. */
  mayRead: boolean;
  now?: Date;
  db?: PageDb;
}): Promise<MissingAbilities> {
  const { projectId, windowDays, mayRead } = options;
  const to = options.now ?? new Date();
  const db = options.db ?? getDb();
  const window = { from: new Date(to.getTime() - windowDays * DAY_MS), to };
  const { tasks, capped } = await loadPageTasks(projectId, window, db);
  const read = await loadAbilityGroups({ projectId, tasks, db });
  return missingAbilitiesView(
    projectId,
    { ...read, partial: read.partial || capped },
    { windowDays, mayRead },
  );
}

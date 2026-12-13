import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { jobs } from "@/lib/jobs/schema";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { traceTurns } from "../schema";
import { fillTurnSources } from "./sources";

/**
 * The backfill of turn sources (FCI-96): `agent_key` and `mcp_server` of the turns stored before
 * migration 0146. The build fills every turn it writes (`writeTurnPage`), so only older turns need
 * this, once per project.
 *
 * - One `backfill_turn_sources` job per project walks its turns by id, a small batch at a time.
 *   Each batch is one short statement (`fillTurnSources`), so no long lock is held.
 * - Only turns where both columns are null are read: a turn the build already filled keeps its
 *   source, and a second run changes nothing.
 * - A run that reaches its time budget queues the next one with its cursor (`afterId`).
 * - The drain's before-step queues the first job of each project that has a turn with no source
 *   and never had this job (`jobs` is never pruned, so that is a durable "done" mark).
 */

export const BACKFILL_TURN_SOURCES_JOB = "backfill_turn_sources";

/** Turns per batch: one short statement each. */
export const BACKFILL_BATCH_SIZE = 200;
/** A run's wall-clock budget; past it, the next job carries on. */
export const BACKFILL_TIME_BUDGET_MS = 30_000;
/** Projects queued per drain at most. */
const PROJECTS_PER_DRAIN = 20;

const logger = getLogger("ledger/backfill-sources");

type Db = ReturnType<typeof getDb>;

export interface BackfillDeps {
  db: Db;
  batchSize: number;
  timeBudgetMs: number;
  now: () => number;
}

export interface BackfillResult {
  /** Turns with no source read by this run. */
  scanned: number;
  /** True when the run reached the project's last turn. */
  done: boolean;
}

export async function backfillTurnSources(
  projectId: string,
  payload: unknown,
  overrides: Partial<BackfillDeps> = {},
): Promise<BackfillResult> {
  const deps: BackfillDeps = {
    db: overrides.db ?? getDb(),
    batchSize: BACKFILL_BATCH_SIZE,
    timeBudgetMs: BACKFILL_TIME_BUDGET_MS,
    now: Date.now,
    ...overrides,
  };
  const startedAt = deps.now();
  let afterId = parseBackfillCursor(payload);
  let scanned = 0;
  for (;;) {
    const ids = await unfilledTurnIds(deps.db, projectId, afterId, deps.batchSize);
    if (ids.length > 0) await fillTurnSources(deps.db, projectId, ids);
    scanned += ids.length;
    const last = ids.at(-1);
    if (!last || ids.length < deps.batchSize) {
      logger.info({ project_id: projectId, scanned }, "turn sources backfill completed");
      return { scanned, done: true };
    }
    afterId = last;
    if (deps.now() - startedAt >= deps.timeBudgetMs) {
      await deps.db
        .insert(jobs)
        .values({
          projectId,
          kind: BACKFILL_TURN_SOURCES_JOB,
          status: "queued",
          payload: { afterId },
        });
      logger.info({ project_id: projectId, scanned }, "turn sources backfill continues");
      return { scanned, done: false };
    }
  }
}

/** Queue the first backfill of each project that has a turn with no source and never had one. */
export async function enqueueDueSourceBackfills(db: Db = getDb()): Promise<{ enqueued: number }> {
  const rows = await db.execute(sql`
    insert into ${jobs} (project_id, kind, status, payload)
    select p.id, ${BACKFILL_TURN_SOURCES_JOB}, 'queued', null
    from projects p
    where exists (
        select 1 from trace_turns t
        where t.project_id = p.id and t.agent_key is null and t.mcp_server is null)
      and not exists (
        select 1 from ${jobs} j where j.project_id = p.id and j.kind = ${BACKFILL_TURN_SOURCES_JOB})
    limit ${PROJECTS_PER_DRAIN}
    returning id`);
  return { enqueued: rows.rows.length };
}

/** The cursor a follow-up job carries; null starts from the first turn. */
export function parseBackfillCursor(payload: unknown): string | null {
  const afterId =
    payload && typeof payload === "object" ? (payload as { afterId?: unknown }).afterId : null;
  return typeof afterId === "string" && /^[0-9a-f-]{36}$/i.test(afterId) ? afterId : null;
}

async function unfilledTurnIds(
  db: Db,
  projectId: string,
  afterId: string | null,
  limit: number,
): Promise<string[]> {
  const rows = await db
    .select({ id: traceTurns.id })
    .from(traceTurns)
    .where(
      and(
        eq(traceTurns.projectId, projectId),
        isNull(traceTurns.agentKey),
        isNull(traceTurns.mcpServer),
        afterId ? gt(traceTurns.id, afterId) : undefined,
      ),
    )
    .orderBy(asc(traceTurns.id))
    .limit(limit);
  return rows.map((row) => row.id);
}

import { and, asc, count, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import {
  storedClickHouseKeys,
  withOnlyRetries,
  writeVersion,
} from "@/lib/platform/clickhouse/only";
import { ch, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import {
  withClickHouseWrites,
  writeClickHouse,
  writeClickHouseRows,
} from "@/lib/platform/clickhouse/write";
import { getDb } from "@/lib/platform/db/client";
import { buildScoreRow, scorersReader, scoresReader } from "@/lib/views/scorers/clickhouse-write";
import { scorerSummariesCh, scorerTrendCh, scoresCh } from "./clickhouse-reads";
import { scoreKey } from "./clickhouse-write";
import { parseDefinition, parseFilter, readsOf, TASK_SCORERS_ACTOR } from "./config";
import { type ScorerRow, traceScorers, traceScorerTasks } from "./schema";
import type {
  JudgeConfig,
  JudgeReads,
  Scorer,
  ScorerDefinition,
  ScorerDraft,
  ScorerScope,
  TraceScore,
} from "./types";

type Db = ReturnType<typeof getDb>;
/** The database, or the transaction a caller already holds. */
export type ScorerDb = Pick<
  Db,
  "select" | "insert" | "update" | "delete" | "execute" | "transaction"
>;

export interface NewTraceScore extends TraceScore {
  judgeReads?: JudgeReads | "";
  scorerId: string;
  projectId: string;
  traceId: string;
  traceStartedAt: Date;
}

/** A scorer's results over a window. `passRate` is null for a numeric judge, or without results. */
export interface ScorerSummary {
  scored: number;
  passRate: number | null;
  average: number | null;
}

export async function listScorers(projectId: string, db: ScorerDb = getDb()): Promise<Scorer[]> {
  const rows = await db
    .select()
    .from(traceScorers)
    .where(eq(traceScorers.projectId, projectId))
    .orderBy(asc(traceScorers.createdAt), asc(traceScorers.id));
  return scorersOf(rows, db);
}

/** The scorers attached to a task, oldest first. */
export async function listTaskScorers(
  projectId: string,
  taskId: string,
  db: ScorerDb = getDb(),
): Promise<Scorer[]> {
  const rows = await db
    .select({ scorer: traceScorers })
    .from(traceScorerTasks)
    .innerJoin(traceScorers, eq(traceScorers.id, traceScorerTasks.scorerId))
    .where(
      and(
        eq(traceScorerTasks.projectId, projectId),
        eq(traceScorerTasks.taskId, taskId),
        eq(traceScorers.scope, "tasks"),
      ),
    )
    .orderBy(asc(traceScorers.createdAt), asc(traceScorers.id));
  return scorersOf(
    rows.map((row) => row.scorer),
    db,
  );
}

export async function getScorer(
  projectId: string,
  scorerId: string,
  db: ScorerDb = getDb(),
): Promise<Scorer | null> {
  const [row] = await db
    .select()
    .from(traceScorers)
    .where(and(eq(traceScorers.projectId, projectId), eq(traceScorers.id, scorerId)));
  return row ? ((await scorersOf([row], db))[0] ?? null) : null;
}

/**
 * Of these scorers, the ids the system made (`TASK_SCORERS_ACTOR`): the seed, the conversion of
 * migration 0055 and the sync of a task scorer.
 */
export async function systemScorerIds(
  projectId: string,
  scorerIds: readonly string[],
  db: Pick<ScorerDb, "select"> = getDb(),
): Promise<Set<string>> {
  if (scorerIds.length === 0) return new Set();
  const rows = await db
    .select({ id: traceScorers.id })
    .from(traceScorers)
    .where(
      and(
        eq(traceScorers.projectId, projectId),
        inArray(traceScorers.id, [...scorerIds]),
        eq(traceScorers.createdBy, TASK_SCORERS_ACTOR),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** The scorers that count against `MAX_SCORERS`: all but the ones the system made for tasks. */
export async function countScorers(projectId: string, db: ScorerDb = getDb()): Promise<number> {
  const [row] = await db
    .select({ count: count() })
    .from(traceScorers)
    .where(
      and(eq(traceScorers.projectId, projectId), ne(traceScorers.createdBy, TASK_SCORERS_ACTOR)),
    );
  return row?.count ?? 0;
}

export async function createScorer(
  projectId: string,
  draft: ScorerDraft,
  actor: string,
  db: ScorerDb = getDb(),
): Promise<string> {
  const { tasks, ...settings } = draft;
  const config = configWith(draft, { reads: "tool_calls" });
  return withClickHouseWrites(db, () =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .insert(traceScorers)
        .values({
          projectId,
          ...settings,
          config,
          scope: scopeOf(tasks),
          createdBy: actor,
          updatedBy: actor,
        })
        .returning({ id: traceScorers.id });
      if (!row) throw new Error("the scorer insert returned no row");
      await writeScorerToClickHouse(tx, projectId, row.id);
      await replaceTasks(projectId, row.id, tasks, tx);
      return row.id;
    }),
  );
}

/**
 * Replace a scorer's settings, except its kind. Stored results stay. False when there is none.
 * `readsToolCalls`: a judge from before the tool calls reads them from now on.
 */
export async function updateScorer(
  projectId: string,
  scorerId: string,
  draft: ScorerDraft,
  actor: string,
  db: ScorerDb = getDb(),
  { readsToolCalls = false }: { readsToolCalls?: boolean } = {},
): Promise<boolean> {
  const { kind, enabled, tasks, ...settings } = draft;
  return withClickHouseWrites(db, () =>
    db.transaction(async (tx) => {
      const [stored] = await tx
        .select({ config: traceScorers.config })
        .from(traceScorers)
        .where(and(eq(traceScorers.projectId, projectId), eq(traceScorers.id, scorerId)))
        .for("update");
      const reads = readingOf(stored?.config);
      const config = configWith(draft, readsToolCalls && !reads.reads ? readsFromNow() : reads);
      const rows = await tx
        .update(traceScorers)
        .set({
          ...settings,
          config,
          ...enabledChange(enabled),
          scope: scopeOf(tasks),
          updatedBy: actor,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(traceScorers.projectId, projectId),
            eq(traceScorers.id, scorerId),
            eq(traceScorers.kind, kind),
          ),
        )
        .returning({ id: traceScorers.id });
      if (rows.length === 0) return false;
      await writeScorerToClickHouse(tx, projectId, scorerId);
      await replaceTasks(projectId, scorerId, tasks, tx);
      return true;
    }),
  );
}

/** Let these judges read the tool calls from now on. One that does already stays as it is. */
export async function readToolCalls(
  scorers: readonly Scorer[],
  actor: string,
  db: ScorerDb = getDb(),
): Promise<void> {
  for (const { id, projectId, createdAt: _, updatedAt: __, ...draft } of scorers) {
    if (readsOf(draft) !== "reply") continue;
    await updateScorer(projectId, id, draft, actor, db, { readsToolCalls: true });
  }
}

/**
 * Attach a scorer to a task; from its next sweep it scores the task's traces. One that scores every
 * trace is narrowed to this task. False when there is none.
 */
export async function attachScorer(
  projectId: string,
  scorerId: string,
  taskId: string,
  actor: string,
  db: ScorerDb = getDb(),
): Promise<boolean> {
  return withClickHouseWrites(db, () =>
    db.transaction(async (tx) => {
      const rows = await tx
        .update(traceScorers)
        .set({ scope: "tasks", updatedBy: actor, updatedAt: new Date() })
        .where(and(eq(traceScorers.projectId, projectId), eq(traceScorers.id, scorerId)))
        .returning({ id: traceScorers.id });
      if (rows.length === 0) return false;
      await writeScorerToClickHouse(tx, projectId, scorerId);
      await tx
        .insert(traceScorerTasks)
        .values({ projectId, scorerId, taskId })
        .onConflictDoNothing();
      return true;
    }),
  );
}

/**
 * Detach a scorer from a task: no new score for the task's traces. Stored results stay, and the
 * scorer keeps its scope, so one without a task left scores nothing. False when it was not attached.
 */
export async function detachScorer(
  projectId: string,
  scorerId: string,
  taskId: string,
  actor: string,
  db: ScorerDb = getDb(),
): Promise<boolean> {
  return withClickHouseWrites(db, () =>
    db.transaction(async (tx) => {
      const rows = await tx
        .delete(traceScorerTasks)
        .where(
          and(
            eq(traceScorerTasks.projectId, projectId),
            eq(traceScorerTasks.scorerId, scorerId),
            eq(traceScorerTasks.taskId, taskId),
          ),
        )
        .returning({ scorerId: traceScorerTasks.scorerId });
      if (rows.length === 0) return false;
      await tx
        .update(traceScorers)
        .set({ updatedBy: actor, updatedAt: new Date() })
        .where(eq(traceScorers.id, scorerId));
      await writeScorerToClickHouse(tx, projectId, scorerId);
      return true;
    }),
  );
}

/** Switch a scorer. On again, it starts at now: it does not score the time it was off. */
export async function setScorerEnabled(
  projectId: string,
  scorerId: string,
  enabled: boolean,
  actor: string,
  db: ScorerDb = getDb(),
): Promise<boolean> {
  return withClickHouseWrites(db, () =>
    db.transaction(async (tx) => {
      const rows = await tx
        .update(traceScorers)
        .set({ ...enabledChange(enabled), updatedBy: actor, updatedAt: new Date() })
        .where(and(eq(traceScorers.projectId, projectId), eq(traceScorers.id, scorerId)))
        .returning({ id: traceScorers.id });
      if (rows.length === 0) return false;
      await writeScorerToClickHouse(tx, projectId, scorerId);
      return true;
    }),
  );
}

/** Delete a scorer and every result it stored. */
export async function deleteScorer(
  projectId: string,
  scorerId: string,
  db: ScorerDb = getDb(),
): Promise<boolean> {
  return withClickHouseWrites(db, () =>
    db.transaction(async (tx) => {
      const rows = await tx
        .delete(traceScorers)
        .where(and(eq(traceScorers.projectId, projectId), eq(traceScorers.id, scorerId)))
        .returning({ id: traceScorers.id });
      if (rows.length === 0) return false;
      // Its copy deletes the scorer and, as the cascade here, its scores in ClickHouse.
      await writeScorerToClickHouse(tx, projectId, scorerId);
      return true;
    }),
  );
}

const SCORES = { ...scoresReader, table: "scores" } as const;

/**
 * Store results in ClickHouse, their only store (ADR-0025): each score ClickHouse does not hold yet
 * is built (`buildScoreRow`) and written; a trace the scorer already scored keeps its first score.
 * Returns the scores added. A failed ClickHouse read or write throws.
 */
export async function insertTraceScores(
  scores: readonly NewTraceScore[],
  db: ScorerDb = getDb(),
): Promise<number> {
  if (scores.length === 0) return 0;
  const byProject = new Map<string, Map<string, NewTraceScore>>();
  for (const score of scores) {
    const project = byProject.get(score.projectId) ?? new Map<string, NewTraceScore>();
    const key = scoreKey(score.scorerId, score.traceId);
    if (!project.has(key)) project.set(key, score);
    byProject.set(score.projectId, project);
  }
  const version = writeVersion();
  const scoredAt = new Date();
  let added = 0;
  for (const [projectId, project] of byProject) {
    const keys = [...project.keys()];
    const stored = await withOnlyRetries("scores", projectId, keys.length, (client) =>
      storedClickHouseKeys(client, "scores", scoresReader.keyExpr, projectId, keys),
    );
    const fresh = keys.filter((key) => !stored.has(key));
    await writeClickHouseRows(
      db,
      SCORES,
      projectId,
      fresh.map((key) => buildScoreRow(project.get(key) as NewTraceScore, version, scoredAt)),
    );
    added += fresh.length;
  }
  return added;
}

/** Per scorer id, its results of traces that started at or after `since`; with a task, only of its traces. */
export async function scorerSummaries(
  projectId: string,
  since: Date,
  _db?: ScorerDb,
  taskId?: string,
): Promise<Map<string, ScorerSummary>> {
  const rows = await scorerSummariesCh(await telemetryReadClient(), projectId, since, taskId);
  return new Map(rows.map(({ scorerId, ...summary }) => [scorerId, summary]));
}

/** One scorer's results per UTC day, oldest first; with a task, only of its traces. A day without results has no row. */
export async function scorerTrend(
  projectId: string,
  scorerId: string,
  since: Date,
  _db?: ScorerDb,
  taskId?: string,
): Promise<(ScorerSummary & { day: string })[]> {
  return scorerTrendCh(await telemetryReadClient(), projectId, scorerId, since, taskId);
}

export interface LatestScore extends TraceScore {
  traceId: string;
  traceStartedAt: Date;
  scoredAt: Date;
}

export async function latestScores(
  projectId: string,
  scorerId: string,
  limit: number,
  _db?: ScorerDb,
): Promise<LatestScore[]> {
  const scores = await scoresCh(
    await telemetryReadClient(),
    projectId,
    ch`scorer_id = ${scorerId}`,
    raw(`ORDER BY trace_started_at DESC, trace_id DESC LIMIT ${Math.trunc(limit)}`),
  );
  return scores.map(({ traceId, traceStartedAt, scoredAt, value, passed, confidence }) => ({
    traceId,
    traceStartedAt,
    scoredAt,
    value,
    passed,
    confidence,
  }));
}

export interface ScoreOfTrace extends TraceScore {
  scorerId: string;
  scorerName: string;
}

/** The results of one trace, by scorer name. */
export async function scoresOfTrace(
  projectId: string,
  traceId: string,
  db: ScorerDb = getDb(),
): Promise<ScoreOfTrace[]> {
  // The results from ClickHouse, the scorers (their names and order) from Postgres.
  const scores = await scoresCh(await telemetryReadClient(), projectId, ch`trace_id = ${traceId}`);
  if (scores.length === 0) return [];
  const byScorer = new Map(scores.map((score) => [score.scorerId, score]));
  const scorers = await db
    .select({ id: traceScorers.id, name: traceScorers.name })
    .from(traceScorers)
    .where(inArray(traceScorers.id, [...byScorer.keys()]))
    .orderBy(asc(traceScorers.name), asc(traceScorers.id));
  return scorers.flatMap(({ id, name }) => {
    const score = byScorer.get(id);
    return score
      ? [
          {
            scorerId: id,
            scorerName: name,
            value: score.value,
            passed: score.passed,
            confidence: score.confidence,
          },
        ]
      : [];
  });
}

/** Which of these traces the scorer already scored. */
export async function scoredTraceIds(
  scorerId: string,
  traceIds: readonly string[],
  db: ScorerDb = getDb(),
): Promise<Set<string>> {
  if (traceIds.length === 0) return new Set();
  // The scorer's project bounds the read: the results are kept by project.
  const [scorer] = await db
    .select({ projectId: traceScorers.projectId })
    .from(traceScorers)
    .where(eq(traceScorers.id, scorerId));
  if (!scorer) return new Set();
  const scores = await scoresCh(
    await telemetryReadClient(),
    scorer.projectId,
    ch`scorer_id = ${scorerId} AND trace_id IN ${[...traceIds]}`,
  );
  return new Set(scores.map((score) => score.traceId));
}

/** Rows as scorers with their tasks, in order. One whose stored settings no longer parse is left out (it is then never run). */
export async function scorersOf(
  rows: readonly ScorerRow[],
  db: ScorerDb = getDb(),
): Promise<Scorer[]> {
  const scoped = rows.filter((row) => row.scope === "tasks").map((row) => row.id);
  const links =
    scoped.length === 0
      ? []
      : await db
          .select({ scorerId: traceScorerTasks.scorerId, taskId: traceScorerTasks.taskId })
          .from(traceScorerTasks)
          .where(inArray(traceScorerTasks.scorerId, scoped))
          .orderBy(asc(traceScorerTasks.createdAt), asc(traceScorerTasks.taskId));
  const tasks = new Map<string, string[]>(scoped.map((id) => [id, []]));
  for (const { scorerId, taskId } of links) tasks.get(scorerId)?.push(taskId);
  return rows.flatMap((row) => scorerOf(row, tasks.get(row.id) ?? null) ?? []);
}

function scorerOf(row: ScorerRow, tasks: string[] | null): Scorer | null {
  const definition = parseDefinition(row.kind, row.config);
  const filter = parseFilter(row.filter);
  if ("ok" in definition || !filter) return null;
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    filter,
    tasks,
    sampleRate: row.sampleRate,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...definition,
  };
}

type Reading = Pick<JudgeConfig, "reads" | "readsSince">;

function readsFromNow(): Reading {
  return { reads: "tool_calls", readsSince: new Date().toISOString() };
}

/** What a stored judge reads. */
function readingOf(config: unknown): Reading {
  const parsed = parseDefinition("judge", config);
  if ("ok" in parsed || parsed.kind !== "judge") return {};
  const { reads, readsSince } = parsed.config;
  return { ...(reads ? { reads } : {}), ...(readsSince ? { readsSince } : {}) };
}

/** The config as it is stored: what a draft says of the reading does not count. */
function configWith(definition: ScorerDefinition, reading: Reading): ScorerDefinition["config"] {
  if (definition.kind !== "judge") return definition.config;
  const { prompt, output } = definition.config;
  return { prompt, output, ...reading };
}

function scopeOf(tasks: ScorerDraft["tasks"]): ScorerScope {
  return tasks === null ? "all" : "tasks";
}

/** Make a scorer's links exactly these; a kept link keeps its place. */
async function replaceTasks(
  projectId: string,
  scorerId: string,
  tasks: ScorerDraft["tasks"],
  db: Pick<ScorerDb, "delete" | "insert">,
): Promise<void> {
  const ids = [...(tasks ?? [])];
  await db
    .delete(traceScorerTasks)
    .where(
      and(
        eq(traceScorerTasks.scorerId, scorerId),
        ids.length > 0 ? notInArray(traceScorerTasks.taskId, ids) : undefined,
      ),
    );
  if (ids.length > 0)
    await db
      .insert(traceScorerTasks)
      .values(ids.map((taskId) => ({ projectId, scorerId, taskId })))
      .onConflictDoNothing();
}

/** The column changes of a switch: a judge that waits is asked at once, and the cursor moves to now only on a change from off to on. */
function enabledChange(enabled: boolean) {
  return {
    enabled,
    judgeAttempts: 0,
    judgeRetryAt: null,
    cursorAt: sql`case when ${enabled} and not ${traceScorers.enabled} then now() else ${traceScorers.cursorAt} end`,
    cursorTraceId: sql`case when ${enabled} and not ${traceScorers.enabled} then '' else ${traceScorers.cursorTraceId} end`,
  };
}

/** The ClickHouse copy reads the scorer again (ADR-0025). */
function writeScorerToClickHouse(db: ScorerDb, projectId: string, scorerId: string): Promise<void> {
  return writeClickHouse(db, scorersReader, [{ projectId, key: scorerId }]);
}

import { sql } from "drizzle-orm";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/backfill";
import { type BuiltRow, chTimeOf } from "@/lib/platform/clickhouse/only";
import {
  type CopyRow,
  chTime,
  keyList,
  selectRows,
  type TableReader,
} from "@/lib/platform/clickhouse/write";
import type { traceScores } from "@/lib/views/scorers/schema";

/**
 * The ClickHouse copies of `trace_scorers` (to `scorers`) and `trace_scores` (to `scores`),
 * ADR-0025. The store writes each scorer it changes and each score it adds. A deleted scorer
 * takes its scores with it in Postgres (on delete cascade), so its write deletes them in ClickHouse
 * too.
 */

/** The key of a score: its scorer and its trace. */
export function scoreKey(scorerId: string, traceId: string): string {
  return `${scorerId}:${traceId}`;
}

export const scoresReader: TableReader = {
  table: "scores",
  keyExpr: "concat(scorer_id, ':', trace_id)",
  read: (db, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select s.project_id::text as project_id,
          ${chTime(sql`s.trace_started_at`)} as trace_started_at, s.scorer_id::text as scorer_id,
          s.trace_id, s.value, s.passed, s.confidence, ${chTime(sql`s.scored_at`)} as scored_at,
          ${version}::int8 as version, 0 as is_deleted,
          s.scorer_id::text || ':' || s.trace_id as _key
        from trace_scores s
        where s.project_id = ${projectId}::uuid
          and s.trace_id in ${keyList(keys.map((key) => key.slice(key.indexOf(":") + 1)))}
          and s.scorer_id::text || ':' || s.trace_id in ${keyList(keys)}`,
    ),
};

/**
 * The `scores` row of a score as Postgres would store it, without a Postgres read: the builder of
 * the setting `telemetry.clickhouse.only` (`platform/clickhouse/only.ts`). Same columns, defaults
 * and text as {@link scoresReader} (`only-builders` integration test). `scoredAt` stands for the
 * column's `now()` when the score has none.
 */
export function buildScoreRow(
  score: typeof traceScores.$inferInsert,
  version: number,
  scoredAt: Date,
): BuiltRow {
  return {
    project_id: score.projectId,
    trace_started_at: chTimeOf(score.traceStartedAt),
    scorer_id: score.scorerId,
    trace_id: score.traceId,
    value: score.value,
    passed: score.passed ?? null,
    confidence: score.confidence ?? null,
    scored_at: chTimeOf(score.scoredAt ?? scoredAt),
    version,
    is_deleted: 0,
    _key: scoreKey(score.scorerId, score.traceId),
  };
}

export const scorersReader: TableReader = {
  table: "scorers",
  keyExpr: "scorer_id",
  read: (db, projectId, keys, version) =>
    selectRows<CopyRow>(
      db,
      sql`select c.project_id::text as project_id, c.id::text as scorer_id, c.name, c.kind,
          c.scope, c.enabled, ${chTime(sql`c.created_at`)} as created_at,
          ${chTime(sql`c.updated_at`)} as updated_at, ${version}::int8 as version, 0 as is_deleted,
          c.id::text as _key
        from trace_scorers c
        where c.project_id = ${projectId}::uuid and c.id in ${keyList(keys, "uuid")}`,
    ),
  cascade: [{ table: "scores", column: "scorer_id" }],
};

registerTelemetryTable({
  copy: scoresReader,
  chDay: "trace_started_at",
  pgDays: (projectId, from, to) =>
    sql`select s.scorer_id::text || ':' || s.trace_id as row_key,
        (s.trace_started_at at time zone 'UTC')::date as day
      from trace_scores s
      where s.project_id = ${projectId}::uuid
        and s.trace_started_at >= ${from}::timestamptz and s.trace_started_at < ${to}::timestamptz`,
  reconcile: true,
});

registerTelemetryTable({
  copy: scorersReader,
  chDay: "created_at",
  pgDays: (projectId, from, to) =>
    sql`select c.id::text as row_key, (c.created_at at time zone 'UTC')::date as day
      from trace_scorers c
      where c.project_id = ${projectId}::uuid
        and c.created_at >= ${from}::timestamptz and c.created_at < ${to}::timestamptz`,
  reconcile: true,
});

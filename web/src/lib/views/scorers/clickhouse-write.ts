import { sql } from "drizzle-orm";
import { type BuiltRow, chTimeOf } from "@/lib/platform/clickhouse/only";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/upkeep";
import {
  type CopyRow,
  chTime,
  keyList,
  type OnlyWriter,
  selectRows,
  type TableReader,
} from "@/lib/platform/clickhouse/write";
import type { NewTraceScore } from "@/lib/views/scorers/schema";

/**
 * The ClickHouse copy of `trace_scorers` (to `scorers`) and the writer of scores (`scores`, their
 * only store), ADR-0025. The store writes each scorer it changes and each score it adds. The write
 * of a deleted scorer deletes its scores in ClickHouse too (`cascade`).
 */

/** The key of a score: its scorer and its trace. */
export function scoreKey(scorerId: string, traceId: string): string {
  return `${scorerId}:${traceId}`;
}

/** The writer of scores (`scores`): ClickHouse is their only store. */
export const scoresReader: OnlyWriter = {
  table: "scores",
  keyExpr: "concat(scorer_id, ':', trace_id)",
};

/**
 * The `scores` row of a score, built from its values (`platform/clickhouse/only.ts`). `scoredAt`
 * stands for the time of the write when the score has none.
 */
export function buildScoreRow(score: NewTraceScore, version: number, scoredAt: Date): BuiltRow {
  return {
    project_id: score.projectId,
    trace_started_at: chTimeOf(score.traceStartedAt),
    scorer_id: score.scorerId,
    trace_id: score.traceId,
    value: score.value,
    passed: score.passed ?? null,
    confidence: score.confidence ?? null,
    judge_reads: score.judgeReads ?? "",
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

registerTelemetryTable({ table: "scores" });
registerTelemetryTable({ table: "scorers" });

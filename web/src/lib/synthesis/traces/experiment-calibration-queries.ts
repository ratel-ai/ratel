import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import type {
  ArmPairAgreementSummary,
  ComparisonFilterSelection,
  ExperimentComparisonCount,
  JaccardByK,
  RankingComparisonRow,
  SelectionDetail,
} from "@/lib/synthesis/experiments/calibration-types";
import type { ExperimentWindow } from "@/lib/synthesis/experiments/service";
import * as fromClickHouse from "./clickhouse/experiment-queries";

/**
 * The calibration reads: the `ratel.experiment.*` log records and the spans of their traces, on
 * ClickHouse (`clickhouse/experiment-queries.ts`).
 */

/** The Postgres handle callers of `getSelectionDetail` pass; the reads take none. */
export type ExperimentCalibrationQueriesDb = Pick<ReturnType<typeof getDb>, "select">;

/** The Postgres handle callers of `listComparedQueries` pass; it takes none. */
export type ComparedQueriesDb = Pick<ReturnType<typeof getDb>, "execute">;

export interface ListRankingComparisonsOptions {
  selection?: ComparisonFilterSelection;
  limit?: number;
  offset?: number;
}

const SERVED_ARM_KEY = "ratel.experiment.served.arm";
const SHADOW_ARM_KEY = "ratel.experiment.shadow.arm";
const SERVED_OUTCOME_KEY = "ratel.experiment.served.outcome";
const SHADOW_OUTCOME_KEY = "ratel.experiment.shadow.outcome";
const SERVED_DURATION_MS_KEY = "ratel.experiment.served.duration_ms";
const SHADOW_DURATION_MS_KEY = "ratel.experiment.shadow.duration_ms";
const SERVED_HIT_COUNT_KEY = "ratel.experiment.served.hit_count";
const SHADOW_HIT_COUNT_KEY = "ratel.experiment.shadow.hit_count";
const ERROR_OUTCOMES = ["error", "timeout"] as const;
const TOP1_KEY = "ratel.experiment.agreement.top1";
const EXACT_ORDER_KEY = "ratel.experiment.agreement.exact_order";
const OVERLAP_COUNT_KEY = "ratel.experiment.agreement.overlap_count";
const JACCARD_KEY = "ratel.experiment.agreement.jaccard_at_k";
const AGREEMENT_K_KEY = "ratel.experiment.agreement.k";
const QUERY_KEY = "ratel.experiment.query";
const RESULT_IDS_KEY = "ratel.experiment.result_ids";
const RESULT_SCORES_KEY = "ratel.experiment.result_scores";
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
/** No selection means no filtering: the caller asked for the whole window. */
const DEFAULT_SELECTION: ComparisonFilterSelection = {
  scope: "all",
  facets: [],
  match: "any",
};
const CALIBRATION_KEYS: fromClickHouse.CalibrationKeys = {
  servedArm: SERVED_ARM_KEY,
  shadowArm: SHADOW_ARM_KEY,
  servedOutcome: SERVED_OUTCOME_KEY,
  shadowOutcome: SHADOW_OUTCOME_KEY,
  servedDurationMs: SERVED_DURATION_MS_KEY,
  shadowDurationMs: SHADOW_DURATION_MS_KEY,
  servedHitCount: SERVED_HIT_COUNT_KEY,
  shadowHitCount: SHADOW_HIT_COUNT_KEY,
  top1: TOP1_KEY,
  exactOrder: EXACT_ORDER_KEY,
  overlapCount: OVERLAP_COUNT_KEY,
  jaccard: JACCARD_KEY,
  agreementK: AGREEMENT_K_KEY,
  query: QUERY_KEY,
  resultIds: RESULT_IDS_KEY,
};

/** Count comparison records per experiment (ranking-shadow kind detection). */
export async function countExperimentComparisons(
  projectId: string,
  experimentNames: string[],
  window: ExperimentWindow,
): Promise<ExperimentComparisonCount[]> {
  if (experimentNames.length === 0) return [];
  return fromClickHouse.comparisonCounts(
    await telemetryReadClient(),
    projectId,
    experimentNames,
    window,
    EXACT_ORDER_KEY,
  );
}

/**
 * Aggregate comparison agreement per (servedArm, shadowArm) direction: the pair grain, the per-k
 * Jaccard buckets and both outcome distributions, from one read of the window.
 */
export async function getRankingComparisonSummary(
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
): Promise<ArmPairAgreementSummary[]> {
  const clickHouse = await telemetryReadClient();
  const { pairRows, kRows, servedOutcomes, shadowOutcomes } =
    await fromClickHouse.rankingComparisonSummary(
      clickHouse,
      projectId,
      experimentName,
      window,
      CALIBRATION_KEYS,
      ERROR_OUTCOMES,
    );
  const jaccardByPair = new Map<string, JaccardByK[]>();
  for (const row of kRows) {
    const key = pairKey(row.servedArm, row.shadowArm);
    jaccardByPair.set(key, [
      ...(jaccardByPair.get(key) ?? []),
      { k: row.k, count: row.count, mean: row.mean },
    ]);
  }
  const outcomesOf = (rows: typeof servedOutcomes) => {
    const byPair = new Map<string, Record<string, number>>();
    for (const row of rows) {
      const key = pairKey(row.servedArm, row.shadowArm);
      byPair.set(key, { ...byPair.get(key), [row.outcome]: row.count });
    }
    return byPair;
  };
  const servedOutcomesByPair = outcomesOf(servedOutcomes);
  const shadowOutcomesByPair = outcomesOf(shadowOutcomes);
  return pairRows.map((row) => {
    const key = pairKey(row.servedArm, row.shadowArm);
    return {
      servedArm: row.servedArm,
      shadowArm: row.shadowArm,
      comparisonCount: row.comparisonCount,
      mismatchCount: row.mismatchCount,
      top1Rate: row.top1Rate,
      exactOrderRate: row.exactOrderRate,
      averageJaccardAtK: row.averageJaccardAtK,
      jaccardByK: jaccardByPair.get(key) ?? [],
      served: {
        outcomes: servedOutcomesByPair.get(key) ?? {},
        errorRate:
          row.servedOutcomeCount === 0 ? null : row.servedErrorCount / row.servedOutcomeCount,
        averageDurationMs: row.servedAverageDurationMs,
        p50DurationMs: row.servedP50DurationMs,
        p95DurationMs: row.servedP95DurationMs,
      },
      shadow: {
        outcomes: shadowOutcomesByPair.get(key) ?? {},
        errorRate:
          row.shadowOutcomeCount === 0 ? null : row.shadowErrorCount / row.shadowOutcomeCount,
        averageDurationMs: row.shadowAverageDurationMs,
        p50DurationMs: row.shadowP50DurationMs,
        p95DurationMs: row.shadowP95DurationMs,
      },
    };
  });
}

/** Count one filtered comparison-browser result set. */
export async function countRankingComparisons(
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
  opts: ListRankingComparisonsOptions,
): Promise<number> {
  return fromClickHouse.countComparisons(
    await telemetryReadClient(),
    projectId,
    experimentName,
    window,
    opts.selection ?? DEFAULT_SELECTION,
    CALIBRATION_KEYS,
  );
}

/** Newest-first comparison rows joined with both arms' ranked results. */
export async function listRankingComparisons(
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
  opts: ListRankingComparisonsOptions,
): Promise<RankingComparisonRow[]> {
  const limit = Math.min(opts.limit ?? DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
  const offset = Math.max(opts.offset ?? 0, 0);
  const rows = await fromClickHouse.comparisonRows(
    await telemetryReadClient(),
    projectId,
    experimentName,
    window,
    opts.selection ?? DEFAULT_SELECTION,
    CALIBRATION_KEYS,
    { limit, offset },
  );

  const results = await selectionResults(
    projectId,
    rows.map((row) => row.selectionId).filter((id): id is string => id !== null),
  );

  return rows.map((row) => {
    const served = armResults(results, row.selectionId, row.servedArm);
    const shadow = armResults(results, row.selectionId, row.shadowArm);
    return {
      selectionId: row.selectionId,
      occurredAt: row.occurredAt,
      traceId: row.traceId,
      query: row.query,
      servedArm: row.servedArm,
      shadowArm: row.shadowArm,
      servedOutcome: row.servedOutcome,
      shadowOutcome: row.shadowOutcome,
      servedDurationMs: row.servedDurationMs,
      shadowDurationMs: row.shadowDurationMs,
      servedHitCount: row.servedHitCount,
      shadowHitCount: row.shadowHitCount,
      top1: row.top1,
      exactOrder: row.exactOrder,
      overlapCount: row.overlapCount,
      jaccardAtK: row.jaccardAtK,
      agreementK: row.agreementK,
      servedResultIds: served?.ids ?? null,
      shadowResultIds: shadow?.ids ?? null,
      servedResultScores: served?.scores ?? null,
      shadowResultScores: shadow?.scores ?? null,
    };
  });
}

/**
 * Every log record of one selection, plus a sampled-trace probe. `_db` is unused: callers pass
 * their Postgres handle, and the reads are on ClickHouse.
 */
export async function getSelectionDetail(
  projectId: string,
  selectionId: string,
  _db?: ExperimentCalibrationQueriesDb,
): Promise<SelectionDetail | null> {
  const clickHouse = await telemetryReadClient();
  const rows = await fromClickHouse.selectionRecords(clickHouse, projectId, selectionId);
  if (rows.length === 0) return null;

  const traceId = rows.find((row) => row.traceId !== null)?.traceId ?? null;
  return {
    selectionId,
    experimentName: rows.find((row) => row.experimentName !== null)?.experimentName ?? null,
    records: rows.map((row) => ({
      id: row.id,
      eventName: row.eventName,
      occurredAt: row.occurredAt,
      traceId: row.traceId,
      arm: row.arm,
      role: row.role,
      experimentAttrs: row.experimentAttrs,
    })),
    traceId,
    traceHasSpans:
      traceId === null ? false : await fromClickHouse.traceHasSpans(clickHouse, projectId, traceId),
  };
}

function pairKey(servedArm: string, shadowArm: string): string {
  return `${servedArm}\u0000${shadowArm}`;
}

interface SelectionArmResults {
  ids: string[] | null;
  scores: number[] | null;
}

/**
 * The results records of the listed selections, read by selection so they cannot multiply the
 * comparison rows. Deliberately not window-bounded: results land near the comparison but may fall
 * outside the queried window.
 */
async function selectionResults(
  projectId: string,
  selectionIds: string[],
): Promise<Map<string, SelectionArmResults>> {
  const results = new Map<string, SelectionArmResults>();
  if (selectionIds.length === 0) return results;
  const rows = await fromClickHouse.selectionResultRows(await telemetryReadClient(), projectId, [
    ...new Set(selectionIds),
  ]);

  for (const row of rows) {
    if (row.selectionId === null || row.arm === null) continue;
    const key = pairKey(row.selectionId, row.arm);
    if (results.has(key)) continue;
    results.set(key, {
      ids: stringArrayFrom(row.experimentAttrs[RESULT_IDS_KEY]),
      scores: numberArrayFrom(row.experimentAttrs[RESULT_SCORES_KEY]),
    });
  }
  return results;
}

function armResults(
  results: Map<string, SelectionArmResults>,
  selectionId: string | null,
  arm: string | null,
): SelectionArmResults | undefined {
  if (selectionId === null || arm === null) return undefined;
  return results.get(pairKey(selectionId, arm));
}

function stringArrayFrom(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((element): element is string => typeof element === "string");
}

function numberArrayFrom(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(
    (element): element is number => typeof element === "number" && Number.isFinite(element),
  );
}

/** One query the arms were compared on, with how often they disagreed. */
export interface ComparedQuery {
  query: string;
  comparisons: number;
  mismatches: number;
  lastSeenAt: Date;
  /**
   * The most recent selection where the arms actually DISAGREED on this query,
   * so a picker offering it as "the arms disagreed on this" can open the same
   * view the Calibration mismatch browser opens. Null when every comparison of
   * this query agreed. Recorded as a pair: a selection id is only resolvable
   * within its experiment.
   */
  mismatchSelectionId: string | null;
  mismatchExperimentName: string | null;
}

/**
 * The queries a project's shadow experiments were actually compared on, worst
 * first (most disagreements, then most traffic).
 *
 * Powers the Playground's prompt picker. Deliberately NOT scoped to one
 * experiment: someone debugging a description wants the queries their agents
 * really send, and which experiment happened to surface a disagreement is
 * incidental to that.
 */
export async function listComparedQueries(
  projectId: string,
  window: ExperimentWindow,
  limit = 20,
  _db?: ComparedQueriesDb,
): Promise<ComparedQuery[]> {
  return fromClickHouse.comparedQueryRows(await telemetryReadClient(), projectId, window, limit, {
    query: QUERY_KEY,
    exactOrder: EXACT_ORDER_KEY,
  });
}

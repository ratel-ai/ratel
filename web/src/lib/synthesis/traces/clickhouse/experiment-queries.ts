import type { ClickHouseClient } from "@clickhouse/client";
import {
  type ChSql,
  ch,
  chRows,
  fromChDateTime,
  join,
  param,
  raw,
} from "@/lib/platform/clickhouse/read-sql";
import type {
  ComparisonFacet,
  ComparisonFilterSelection,
} from "@/lib/synthesis/experiments/calibration-types";
import type { ExperimentWindow } from "@/lib/synthesis/experiments/service";

/**
 * The experiment reads (`../experiment-queries.ts`, `../experiment-lifecycle-queries.ts`,
 * `../experiment-calibration-queries.ts`) on ClickHouse (ADR-0025). Each gives the rows its
 * Postgres twin reads, from `spans` and `logs` with `FINAL`. `logs.experiment_attrs` is the JSON
 * text of the Postgres `jsonb`, so `JSONType` and `JSONExtract*` read it as `jsonb_typeof` and
 * `->>` do.
 */

type Db = ClickHouseClient;

// --- experiment_attrs ---------------------------------------------------------------------------

const ATTRS = raw("coalesce(experiment_attrs, '{}')");

function jsonType(key: string): ChSql {
  return ch`JSONType(${ATTRS}, ${key})`;
}

/** The attribute when it is a JSON string, else NULL (`jsonb_typeof = 'string'`). */
export function stringAttr(key: string): ChSql {
  return ch`if(${jsonType(key)} = 'String', JSONExtractString(${ATTRS}, ${key}), NULL)`;
}

/** The attribute when it is a JSON number, else NULL. */
export function numberAttr(key: string): ChSql {
  return ch`if(${jsonType(key)} IN ('Int64', 'UInt64', 'Double'), JSONExtractFloat(${ATTRS}, ${key}), NULL)`;
}

/** The attribute when it is a JSON boolean, else NULL. */
export function booleanAttr(key: string): ChSql {
  return ch`if(${jsonType(key)} = 'Bool', toBool(JSONExtractBool(${ATTRS}, ${key})), NULL)`;
}

/** `nullif(btrim(value), '')`. */
function blankAsNull(value: ChSql): ChSql {
  return ch`nullIf(trimBoth(${value}), '')`;
}

function inLogWindow(window: ExperimentWindow): ChSql {
  return ch`occurred_at >= ${window.since} AND occurred_at < ${window.until}`;
}

function strings(values: readonly string[]) {
  return param([...values], "Array(String)");
}

/** A Postgres `percentile_cont` over the non-null values: NULL when there is none. */
function percentile(level: number, expression: ChSql): ChSql {
  return ch`quantileExactInclusive(${raw(String(level))})(toFloat64(${expression}))`;
}

/** `avg(case when b then 1 when not b then 0 end)`. */
function booleanRate(expression: ChSql): ChSql {
  return ch`avg(toFloat64(${expression}))`;
}

// --- spans: detection, arm metrics, searches ----------------------------------------------------

/**
 * `selectedTraceRoots`: one representative root per trace with a span in the window (its first
 * root over the whole trace, by start then span id), kept when that root starts in the window.
 */
function selectedRoots(projectId: string, window: ExperimentWindow): ChSql {
  return ch`SELECT trace_id,
      argMin(started_at, tuple(parent_span_id IS NOT NULL, started_at, span_id)) AS root_started_at
    FROM spans FINAL
    WHERE project_id = ${projectId} AND trace_id IN (
      SELECT trace_id FROM spans FINAL
      WHERE project_id = ${projectId} AND started_at >= ${window.since} AND started_at < ${window.until})
    GROUP BY trace_id
    HAVING root_started_at >= ${window.since} AND root_started_at < ${window.until}`;
}

const TAGGED = raw(`experiment_name IS NOT NULL AND experiment_arm IS NOT NULL
  AND trimBoth(experiment_name) != '' AND trimBoth(experiment_arm) != ''`);

/** The grain of `listExperimentDetectionAggregates`: one row per experiment, arm and trace. */
export async function listExperimentTraceArms(
  db: Db,
  projectId: string,
  window: ExperimentWindow,
): Promise<
  { experimentName: string; arm: string; traceId: string; firstSeenAt: Date; lastSeenAt: Date }[]
> {
  const rows = await chRows<{
    experiment_name: string;
    arm: string;
    trace_id: string;
    first_seen_at: string;
    last_seen_at: string;
  }>(
    db,
    ch`SELECT experiment_name, experiment_arm AS arm, trace_id,
        min(started_at) AS first_seen_at, max(started_at) AS last_seen_at
      FROM spans FINAL
      WHERE project_id = ${projectId}
        AND trace_id IN (SELECT trace_id FROM (${selectedRoots(projectId, window)}))
        AND ${TAGGED}
      GROUP BY experiment_name, arm, trace_id`,
  );
  return rows.map((row) => ({
    experimentName: row.experiment_name,
    arm: row.arm,
    traceId: row.trace_id,
    firstSeenAt: fromChDateTime(row.first_seen_at),
    lastSeenAt: fromChDateTime(row.last_seen_at),
  }));
}

/** `getArmMetricAggregates`: per arm, its traces' latency (the arm's root), errors, tokens and searches. */
export async function getArmMetricAggregates(
  db: Db,
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
) {
  return chRows<{
    arm: string;
    traceCount: number;
    errorTraceCount: number;
    averageLatencyMs: number;
    p50LatencyMs: number;
    p95LatencyMs: number;
    averageInputTokens: number;
    averageOutputTokens: number;
    averageCostUsd: number;
    averageSearchCount: number;
    averageSearchHitCount: number | null;
  }>(
    db,
    ch`SELECT arm, count() AS traceCount, countIf(has_error = 1) AS errorTraceCount,
        avg(latency_ms) AS averageLatencyMs,
        ${percentile(0.5, raw("latency_ms"))} AS p50LatencyMs,
        ${percentile(0.95, raw("latency_ms"))} AS p95LatencyMs,
        avg(input_tokens) AS averageInputTokens, avg(output_tokens) AS averageOutputTokens,
        avg(cost_usd) AS averageCostUsd, avg(search_count) AS averageSearchCount,
        if(countIf(search_hit_count IS NULL) > 0, NULL, avg(search_hit_count)) AS averageSearchHitCount
      FROM (
        SELECT trace_id, experiment_arm AS arm,
          argMin(duration_ms, tuple(parent_span_id IS NOT NULL, started_at, span_id)) AS latency_ms,
          max(if(status_code = 2, 1, 0)) AS has_error,
          toFloat64(coalesce(sumIf(input_tokens, span_class = 'llm_call'), 0)) AS input_tokens,
          toFloat64(coalesce(sumIf(output_tokens, span_class = 'llm_call'), 0)) AS output_tokens,
          toFloat64(coalesce(sumIf(cost_usd, span_class = 'llm_call'), 0)) AS cost_usd,
          toFloat64(countIf(span_class = 'ratel_search')) AS search_count,
          if(countIf(span_class = 'ratel_search' AND search_hit_count IS NULL) > 0, NULL,
            toFloat64(coalesce(sumIf(search_hit_count, span_class = 'ratel_search'), 0))) AS search_hit_count
        FROM spans FINAL
        WHERE project_id = ${projectId} AND experiment_name = ${experimentName} AND ${TAGGED}
          AND trace_id IN (SELECT trace_id FROM (${selectedRoots(projectId, window)}))
        GROUP BY trace_id, arm)
      GROUP BY arm
      ORDER BY arm ASC`,
  );
}

/** The rows of `listArmSearchSpans`, before their hits: by arm, then by the trace's root start. */
export async function listArmSearchSpanRows(
  db: Db,
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
): Promise<{ arm: string; traceId: string; spanId: string; reportedHitCount: number | null }[]> {
  const rows = await chRows<{
    arm: string;
    trace_id: string;
    span_id: string;
    search_hit_count: number | null;
  }>(
    db,
    ch`SELECT s.arm AS arm, s.trace_id AS trace_id, s.span_id AS span_id,
        s.search_hit_count AS search_hit_count
      FROM (
        SELECT experiment_arm AS arm, trace_id, span_id, search_hit_count, started_at
        FROM spans FINAL
        WHERE project_id = ${projectId} AND experiment_name = ${experimentName} AND ${TAGGED}
          AND span_class = 'ratel_search') AS s
      INNER JOIN (${selectedRoots(projectId, window)}) AS r ON r.trace_id = s.trace_id
      ORDER BY s.arm ASC, r.root_started_at ASC, s.trace_id ASC, s.started_at ASC, s.span_id ASC`,
  );
  return rows.map((row) => ({
    arm: row.arm,
    traceId: row.trace_id,
    spanId: row.span_id,
    reportedHitCount: row.search_hit_count,
  }));
}

// --- logs: the experiment lifecycle -------------------------------------------------------------

const COMPARISON_EVENT = "ratel.experiment.comparison";
const RESULTS_EVENT = "ratel.experiment.results";

/** `listExperimentLifecycleArmMetrics`: per shadow arm, agreement and the reliability funnel. */
export async function lifecycleArmRows(
  db: Db,
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
  keys: { top1: string; exactOrder: string; jaccard: string; agreementK: string },
  events: { arm: readonly string[]; skip: string; fallback: string; drop: string },
) {
  const comparison = ch`event_name = ${COMPARISON_EVENT}`;
  const k = ch`if(${comparison} AND ${jsonType(keys.agreementK)} IN ('Int64', 'UInt64', 'Double'),
    toInt64(JSONExtractFloat(${ATTRS}, ${keys.agreementK})), NULL)`;
  return chRows<{
    arm: string;
    comparisonCount: number;
    top1Rate: number | null;
    exactOrderRate: number | null;
    averageJaccardAtK: number | null;
    agreementK: number | null;
    skipCount: number;
    fallbackCount: number;
    dropCount: number;
  }>(
    db,
    ch`SELECT experiment_arm AS arm,
        countIf(${comparison}) AS comparisonCount,
        ${booleanRate(ch`if(${comparison}, ${booleanAttr(keys.top1)}, NULL)`)} AS top1Rate,
        ${booleanRate(ch`if(${comparison}, ${booleanAttr(keys.exactOrder)}, NULL)`)} AS exactOrderRate,
        avg(if(${comparison}, ${numberAttr(keys.jaccard)}, NULL)) AS averageJaccardAtK,
        if(uniqExact(${k}) = 1, max(${k}), NULL) AS agreementK,
        countIf(event_name = ${events.skip}) AS skipCount,
        countIf(event_name = ${events.fallback}) AS fallbackCount,
        countIf(event_name = ${events.drop}) AS dropCount
      FROM logs FINAL
      WHERE ${shadowArmLogs(projectId, experimentName, window)}
        AND event_name IN ${strings(events.arm)}
      GROUP BY arm, experiment_role
      ORDER BY arm ASC`,
  );
}

function shadowArmLogs(projectId: string, experimentName: string, window: ExperimentWindow) {
  return ch`project_id = ${projectId} AND experiment_name = ${experimentName}
    AND experiment_role = 'shadow' AND experiment_arm IS NOT NULL
    AND trimBoth(experiment_arm) != '' AND ${inLogWindow(window)}`;
}

/** `listDropReasons`: per shadow arm, its drops by reason (`unknown` without one). */
export async function dropReasonRows(
  db: Db,
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
  dropEvent: string,
  reasonKey: string,
): Promise<{ arm: string; reason: string; count: number }[]> {
  return chRows(
    db,
    ch`SELECT experiment_arm AS arm,
        if(${jsonType(reasonKey)} = 'String', JSONExtractString(${ATTRS}, ${reasonKey}), 'unknown') AS reason,
        count() AS count
      FROM logs FINAL
      WHERE ${shadowArmLogs(projectId, experimentName, window)} AND event_name = ${dropEvent}
      GROUP BY arm, reason
      ORDER BY arm ASC, reason ASC`,
  );
}

/** The keys and events `getExperimentConversionMetrics` reads. */
export interface ConversionNames {
  results: string;
  fallback: string;
  outcome: string;
  invocation: string;
  fallbackEffectiveArm: string;
  outcomeLabel: string;
  outcomeScore: string;
  invocationAttributed: string;
  effectiveArm: string;
  invocationRank: string;
  invocationAgeMs: string;
}

/** `getExperimentConversionMetrics`: outcomes by the arm that served, and later invocations. */
export async function conversionRows(
  db: Db,
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
  names: ConversionNames,
) {
  const serving = ch`SELECT experiment_selection_id AS selection_id, max(experiment_arm) AS serving_arm
    FROM logs FINAL
    WHERE project_id = ${projectId} AND experiment_name = ${experimentName}
      AND event_name = ${names.results} AND experiment_role = 'serving'
      AND experiment_selection_id IS NOT NULL AND experiment_arm IS NOT NULL
      AND trimBoth(experiment_arm) != ''
    GROUP BY selection_id`;
  const fallbacks = ch`SELECT experiment_selection_id AS selection_id,
      max(if(${jsonType(names.fallbackEffectiveArm)} = 'String',
        ${blankAsNull(ch`JSONExtractString(${ATTRS}, ${names.fallbackEffectiveArm})`)}, NULL)) AS fallback_arm
    FROM logs FINAL
    WHERE project_id = ${projectId} AND experiment_name = ${experimentName}
      AND event_name = ${names.fallback} AND experiment_selection_id IS NOT NULL
    GROUP BY selection_id`;
  const outcomes = ch`SELECT coalesce(f.fallback_arm, s.serving_arm) AS effective_arm,
      if(${jsonType(names.outcomeLabel)} = 'String',
        ${blankAsNull(ch`JSONExtractString(${ATTRS}, ${names.outcomeLabel})`)}, NULL) AS outcome_label,
      ${numberAttr(names.outcomeScore)} AS outcome_score
    FROM (SELECT experiment_selection_id, experiment_attrs FROM logs FINAL
      WHERE project_id = ${projectId} AND experiment_name = ${experimentName}
        AND event_name = ${names.outcome} AND ${inLogWindow(window)}) AS o
    LEFT JOIN (${serving}) AS s ON s.selection_id = o.experiment_selection_id
    LEFT JOIN (${fallbacks}) AS f ON f.selection_id = o.experiment_selection_id`;
  const attributed = ch`(${jsonType(names.invocationAttributed)} = 'Bool'
    AND JSONExtractBool(${ATTRS}, ${names.invocationAttributed}) = 1)`;
  const invocations = ch`SELECT
      if(${attributed} AND ${jsonType(names.effectiveArm)} = 'String',
        ${blankAsNull(ch`JSONExtractString(${ATTRS}, ${names.effectiveArm})`)}, NULL) AS effective_arm,
      if(${attributed} AND ${jsonType(names.invocationRank)} IN ('Int64', 'UInt64', 'Double'),
        toInt64(JSONExtractFloat(${ATTRS}, ${names.invocationRank})), NULL) AS invocation_rank,
      if(${attributed} AND ${jsonType(names.invocationAgeMs)} IN ('Int64', 'UInt64', 'Double'),
        JSONExtractFloat(${ATTRS}, ${names.invocationAgeMs}), NULL) AS invocation_age_ms
    FROM logs FINAL
    WHERE project_id = ${projectId} AND experiment_name = ${experimentName}
      AND event_name = ${names.invocation} AND ${inLogWindow(window)}`;
  const [byArm, labels, invocationsByArm, ranks, totals] = await Promise.all([
    chRows<{
      arm: string | null;
      outcomeCount: number;
      unlabeledOutcomeCount: number;
      averageOutcomeScore: number | null;
    }>(
      db,
      ch`SELECT effective_arm AS arm, count() AS outcomeCount,
          countIf(outcome_label IS NULL) AS unlabeledOutcomeCount,
          avg(outcome_score) AS averageOutcomeScore
        FROM (${outcomes}) GROUP BY arm`,
    ),
    chRows<{ arm: string | null; label: string; count: number }>(
      db,
      ch`SELECT effective_arm AS arm, assumeNotNull(outcome_label) AS label, count() AS count
        FROM (${outcomes}) WHERE outcome_label IS NOT NULL GROUP BY arm, label`,
    ),
    chRows<{
      arm: string;
      invocationCount: number;
      servedInvocationCount: number;
      notServedInvocationCount: number;
      averageInvocationAgeMs: number | null;
    }>(
      db,
      ch`SELECT assumeNotNull(effective_arm) AS arm, count() AS invocationCount,
          countIf(invocation_rank >= 0) AS servedInvocationCount,
          countIf(invocation_rank = -1) AS notServedInvocationCount,
          avg(invocation_age_ms) AS averageInvocationAgeMs
        FROM (${invocations}) WHERE effective_arm IS NOT NULL GROUP BY arm`,
    ),
    chRows<{ arm: string; rank: number; count: number }>(
      db,
      ch`SELECT assumeNotNull(effective_arm) AS arm, assumeNotNull(invocation_rank) AS rank,
          count() AS count
        FROM (${invocations})
        WHERE effective_arm IS NOT NULL AND invocation_rank IS NOT NULL
        GROUP BY arm, rank`,
    ),
    chRows<{ invocationCount: number; attributedInvocationCount: number }>(
      db,
      ch`SELECT count() AS invocationCount, countIf(effective_arm IS NOT NULL) AS attributedInvocationCount
        FROM (${invocations})`,
    ),
  ]);
  return { outcomes: byArm, labels, invocations: invocationsByArm, ranks, totals: totals[0] };
}

/** `getExperimentLifecycleDiagnostics`: whether arm lifecycle events reached the window. */
export async function lifecycleDiagnostics(
  db: Db,
  projectId: string,
  window: ExperimentWindow,
  armEvents: readonly string[],
): Promise<{ hasLifecycleEvents: boolean; latestLogAt: Date | null }> {
  const [row] = await chRows<{ in_window: number; latest: string | null }>(
    db,
    ch`SELECT countIf(${inLogWindow(window)}) AS in_window,
        if(count() = 0, NULL, max(occurred_at)) AS latest
      FROM logs FINAL
      WHERE project_id = ${projectId} AND event_name IN ${strings(armEvents)}`,
  );
  return {
    hasLifecycleEvents: (row?.in_window ?? 0) > 0,
    latestLogAt: row?.latest ? fromChDateTime(row.latest) : null,
  };
}

// --- logs: calibration --------------------------------------------------------------------------

/** The attribute keys the calibration reads. */
export interface CalibrationKeys {
  servedArm: string;
  shadowArm: string;
  servedOutcome: string;
  shadowOutcome: string;
  servedDurationMs: string;
  shadowDurationMs: string;
  servedHitCount: string;
  shadowHitCount: string;
  top1: string;
  exactOrder: string;
  overlapCount: string;
  jaccard: string;
  agreementK: string;
  query: string;
  resultIds: string;
}

/** `servedArmColumn`. */
function servedArm(keys: CalibrationKeys): ChSql {
  return blankAsNull(stringAttr(keys.servedArm));
}

/** `shadowArmColumn`: comparison records are attributed to the shadow arm. */
function shadowArm(keys: CalibrationKeys): ChSql {
  return ch`coalesce(${blankAsNull(stringAttr(keys.shadowArm))}, nullIf(trimBoth(experiment_arm), ''))`;
}

/** `countExperimentComparisons`: comparison records per experiment. */
export async function comparisonCounts(
  db: Db,
  projectId: string,
  experimentNames: readonly string[],
  window: ExperimentWindow,
  exactOrderKey: string,
): Promise<{ experimentName: string; comparisonCount: number; mismatchCount: number }[]> {
  return chRows(
    db,
    ch`SELECT assumeNotNull(experiment_name) AS experimentName, count() AS comparisonCount,
        countIf(${booleanAttr(exactOrderKey)} = false) AS mismatchCount
      FROM logs FINAL
      WHERE project_id = ${projectId} AND experiment_name IN ${strings(experimentNames)}
        AND event_name = ${COMPARISON_EVENT} AND ${inLogWindow(window)}
      GROUP BY experimentName
      ORDER BY experimentName ASC`,
  );
}

/** The comparison records of one experiment in the window. */
function comparisonLogs(projectId: string, experimentName: string, window: ExperimentWindow) {
  return ch`project_id = ${projectId} AND experiment_name = ${experimentName}
    AND event_name = ${COMPARISON_EVENT} AND ${inLogWindow(window)}`;
}

/** One pair row of `getRankingComparisonSummary`, before its grains are folded. */
export interface PairSummaryRow {
  servedArm: string;
  shadowArm: string;
  comparisonCount: number;
  mismatchCount: number;
  top1Rate: number | null;
  exactOrderRate: number | null;
  averageJaccardAtK: number | null;
  servedOutcomeCount: number;
  servedErrorCount: number;
  servedAverageDurationMs: number | null;
  servedP50DurationMs: number | null;
  servedP95DurationMs: number | null;
  shadowOutcomeCount: number;
  shadowErrorCount: number;
  shadowAverageDurationMs: number | null;
  shadowP50DurationMs: number | null;
  shadowP95DurationMs: number | null;
}

/**
 * `getRankingComparisonSummary`: the pair grain, the per-k Jaccard buckets and both outcome
 * distributions, each its own group by (Postgres reads them in one `GROUPING SETS` scan).
 */
export async function rankingComparisonSummary(
  db: Db,
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
  keys: CalibrationKeys,
  errorOutcomes: readonly string[],
) {
  const pairs = ch`SELECT ${servedArm(keys)} AS served_arm, ${shadowArm(keys)} AS shadow_arm,
      ${booleanAttr(keys.top1)} AS top1, ${booleanAttr(keys.exactOrder)} AS exact_order,
      ${numberAttr(keys.jaccard)} AS jaccard, ${numberAttr(keys.agreementK)} AS agreement_k,
      ${stringAttr(keys.servedOutcome)} AS served_outcome,
      ${stringAttr(keys.shadowOutcome)} AS shadow_outcome,
      ${numberAttr(keys.servedDurationMs)} AS served_duration_ms,
      ${numberAttr(keys.shadowDurationMs)} AS shadow_duration_ms
    FROM logs FINAL
    WHERE ${comparisonLogs(projectId, experimentName, window)}`;
  const from = ch`FROM (${pairs}) WHERE served_arm IS NOT NULL AND shadow_arm IS NOT NULL`;
  const arms = raw(
    "assumeNotNull(served_arm) AS servedArm, assumeNotNull(shadow_arm) AS shadowArm",
  );
  const errors = strings(errorOutcomes);
  const [pairRows, kRows, servedOutcomes, shadowOutcomes] = await Promise.all([
    chRows<PairSummaryRow>(
      db,
      ch`SELECT ${arms}, count() AS comparisonCount,
          countIf(exact_order = false) AS mismatchCount,
          ${booleanRate(raw("top1"))} AS top1Rate,
          ${booleanRate(raw("exact_order"))} AS exactOrderRate,
          avg(jaccard) AS averageJaccardAtK,
          count(served_outcome) AS servedOutcomeCount,
          countIf(served_outcome IN ${errors}) AS servedErrorCount,
          avg(served_duration_ms) AS servedAverageDurationMs,
          ${percentile(0.5, raw("served_duration_ms"))} AS servedP50DurationMs,
          ${percentile(0.95, raw("served_duration_ms"))} AS servedP95DurationMs,
          count(shadow_outcome) AS shadowOutcomeCount,
          countIf(shadow_outcome IN ${errors}) AS shadowErrorCount,
          avg(shadow_duration_ms) AS shadowAverageDurationMs,
          ${percentile(0.5, raw("shadow_duration_ms"))} AS shadowP50DurationMs,
          ${percentile(0.95, raw("shadow_duration_ms"))} AS shadowP95DurationMs
        ${from}
        GROUP BY servedArm, shadowArm
        ORDER BY servedArm ASC, shadowArm ASC`,
    ),
    chRows<{ servedArm: string; shadowArm: string; k: number; count: number; mean: number }>(
      db,
      ch`SELECT ${arms}, toInt64(roundBankers(any(assumeNotNull(agreement_k)))) AS k,
          count(jaccard) AS count, avg(jaccard) AS mean
        ${from} AND agreement_k IS NOT NULL
        GROUP BY servedArm, shadowArm, agreement_k
        HAVING count > 0
        ORDER BY servedArm ASC, shadowArm ASC, agreement_k ASC`,
    ),
    chRows<{ servedArm: string; shadowArm: string; outcome: string; count: number }>(
      db,
      ch`SELECT ${arms}, assumeNotNull(served_outcome) AS outcome, count() AS count
        ${from} AND served_outcome IS NOT NULL
        GROUP BY servedArm, shadowArm, outcome`,
    ),
    chRows<{ servedArm: string; shadowArm: string; outcome: string; count: number }>(
      db,
      ch`SELECT ${arms}, assumeNotNull(shadow_outcome) AS outcome, count() AS count
        ${from} AND shadow_outcome IS NOT NULL
        GROUP BY servedArm, shadowArm, outcome`,
    ),
  ]);
  return { pairRows, kRows, servedOutcomes, shadowOutcomes };
}

/**
 * The condition of the comparison browser (`rankingComparisonWhere`) on `logs`. The reordered
 * facet reads the selections' results records with a join (`reorderedSelections`): ClickHouse
 * has no correlated `exists`.
 */
function comparisonWhere(
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
  selection: ComparisonFilterSelection,
  keys: CalibrationKeys,
): ChSql {
  const scope = selection.scope === "all" ? raw("1") : ch`${booleanAttr(keys.exactOrder)} = false`;
  const base = comparisonLogs(projectId, experimentName, window);
  if (selection.facets.length === 0) return ch`${base} AND ${scope}`;
  const facets = join(
    selection.facets.map((facet) => facetCondition(facet, keys, projectId, experimentName, window)),
    selection.match === "all" ? " AND " : " OR ",
  );
  return ch`${base} AND ${scope} AND (${facets})`;
}

function facetCondition(
  facet: ComparisonFacet,
  keys: CalibrationKeys,
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
): ChSql {
  const servedHits = numberAttr(keys.servedHitCount);
  const shadowHits = numberAttr(keys.shadowHitCount);
  const overlap = numberAttr(keys.overlapCount);
  switch (facet) {
    case "top1":
      return ch`${booleanAttr(keys.top1)} = false`;
    case "order":
      return ch`((experiment_selection_id IS NOT NULL AND ${servedArm(keys)} IS NOT NULL
          AND ${shadowArm(keys)} IS NOT NULL
          AND tuple(assumeNotNull(experiment_selection_id), assumeNotNull(${servedArm(keys)}),
            assumeNotNull(${shadowArm(keys)})) IN (${reorderedSelections(projectId, experimentName, window, keys)}))
        OR (${booleanAttr(keys.exactOrder)} = false AND ${servedHits} = ${overlap}
          AND ${shadowHits} = ${overlap}))`;
    case "missing":
      return ch`${servedHits} > ${overlap}`;
    case "added":
      return ch`${shadowHits} > ${overlap}`;
    case "outcome": {
      const served = stringAttr(keys.servedOutcome);
      const shadow = stringAttr(keys.shadowOutcome);
      return ch`NOT ((${served} IS NULL AND ${shadow} IS NULL) OR coalesce(${served} = ${shadow}, false))`;
    }
  }
}

/**
 * `(selection, served arm, shadow arm)` where a result both arms' results records returned sits
 * at a different rank (`reorderedFilter`): any results record of the served arm against any of the
 * shadow arm, both with a result id array, for the selections of the window's comparisons.
 */
function reorderedSelections(
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
  keys: CalibrationKeys,
): ChSql {
  const ids = ch`arrayMap(x -> if(JSONType(x) = 'String', JSONExtractString(x), x),
    JSONExtractArrayRaw(${ATTRS}, ${keys.resultIds}))`;
  const results = ch`SELECT experiment_selection_id AS selection_id, experiment_arm AS arm, ${ids} AS ids
    FROM logs FINAL
    WHERE project_id = ${projectId} AND event_name = ${RESULTS_EVENT}
      AND experiment_selection_id IS NOT NULL AND experiment_arm IS NOT NULL
      AND ${jsonType(keys.resultIds)} = 'Array'
      AND experiment_selection_id IN (SELECT experiment_selection_id FROM logs FINAL
        WHERE ${comparisonLogs(projectId, experimentName, window)})`;
  return ch`SELECT DISTINCT assumeNotNull(a.selection_id), assumeNotNull(a.arm), assumeNotNull(b.arm)
    FROM (${results}) AS a INNER JOIN (${results}) AS b ON a.selection_id = b.selection_id
    WHERE arrayExists((id, rank) -> indexOf(b.ids, id) > 0 AND indexOf(b.ids, id) != rank,
      a.ids, arrayEnumerate(a.ids))`;
}

/** `countRankingComparisons`. */
export async function countComparisons(
  db: Db,
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
  selection: ComparisonFilterSelection,
  keys: CalibrationKeys,
): Promise<number> {
  const [row] = await chRows<{ count: number }>(
    db,
    ch`SELECT count() AS count FROM logs FINAL
      WHERE ${comparisonWhere(projectId, experimentName, window, selection, keys)}`,
  );
  return row?.count ?? 0;
}

/** The rows of `listRankingComparisons`, newest first, before their results. */
export async function comparisonRows(
  db: Db,
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
  selection: ComparisonFilterSelection,
  keys: CalibrationKeys,
  page: { limit: number; offset: number },
) {
  const rows = await chRows<{
    selectionId: string | null;
    occurredAt: string;
    traceId: string;
    query: string | null;
    servedArm: string | null;
    shadowArm: string | null;
    servedOutcome: string | null;
    shadowOutcome: string | null;
    servedDurationMs: number | null;
    shadowDurationMs: number | null;
    servedHitCount: number | null;
    shadowHitCount: number | null;
    top1: boolean | null;
    exactOrder: boolean | null;
    overlapCount: number | null;
    jaccardAtK: number | null;
    agreementK: number | null;
  }>(
    db,
    ch`SELECT experiment_selection_id AS selectionId, occurred_at AS occurredAt, trace_id AS traceId,
        ${stringAttr(keys.query)} AS query, ${servedArm(keys)} AS servedArm,
        ${shadowArm(keys)} AS shadowArm,
        ${stringAttr(keys.servedOutcome)} AS servedOutcome,
        ${stringAttr(keys.shadowOutcome)} AS shadowOutcome,
        ${numberAttr(keys.servedDurationMs)} AS servedDurationMs,
        ${numberAttr(keys.shadowDurationMs)} AS shadowDurationMs,
        ${numberAttr(keys.servedHitCount)} AS servedHitCount,
        ${numberAttr(keys.shadowHitCount)} AS shadowHitCount,
        ${booleanAttr(keys.top1)} AS top1, ${booleanAttr(keys.exactOrder)} AS exactOrder,
        ${numberAttr(keys.overlapCount)} AS overlapCount, ${numberAttr(keys.jaccard)} AS jaccardAtK,
        ${numberAttr(keys.agreementK)} AS agreementK
      FROM logs FINAL
      WHERE ${comparisonWhere(projectId, experimentName, window, selection, keys)}
      ORDER BY occurred_at DESC, id DESC
      LIMIT ${raw(String(page.limit))} OFFSET ${raw(String(page.offset))}`,
  );
  return rows.map((row) => ({
    ...row,
    occurredAt: fromChDateTime(row.occurredAt),
    // A record with no trace is written with an empty trace id.
    traceId: row.traceId === "" ? null : row.traceId,
  }));
}

/** The results records of these selections, oldest first (`selectionResults`). */
export async function selectionResultRows(
  db: Db,
  projectId: string,
  selectionIds: readonly string[],
): Promise<
  { selectionId: string | null; arm: string | null; experimentAttrs: Record<string, unknown> }[]
> {
  const rows = await chRows<{
    selection_id: string | null;
    arm: string | null;
    experiment_attrs: string | null;
  }>(
    db,
    ch`SELECT experiment_selection_id AS selection_id, experiment_arm AS arm, experiment_attrs
      FROM logs FINAL
      WHERE project_id = ${projectId} AND experiment_selection_id IN ${strings(selectionIds)}
        AND event_name = ${RESULTS_EVENT}
      ORDER BY occurred_at ASC, id ASC`,
  );
  return rows.map((row) => ({
    selectionId: row.selection_id,
    arm: row.arm,
    experimentAttrs: row.experiment_attrs ? JSON.parse(row.experiment_attrs) : {},
  }));
}

/** Every log record of one selection (`getSelectionDetail`). */
export async function selectionRecords(db: Db, projectId: string, selectionId: string) {
  const rows = await chRows<{
    id: string;
    event_name: string;
    occurred_at: string;
    trace_id: string;
    arm: string | null;
    role: string | null;
    experiment_name: string | null;
    experiment_attrs: string | null;
  }>(
    db,
    ch`SELECT id, event_name, occurred_at, trace_id, experiment_arm AS arm,
        experiment_role AS role, experiment_name, experiment_attrs
      FROM logs FINAL
      WHERE project_id = ${projectId} AND experiment_selection_id = ${selectionId}
      ORDER BY occurred_at ASC, event_name ASC, id ASC`,
  );
  return rows.map((row) => ({
    id: row.id,
    eventName: row.event_name,
    occurredAt: fromChDateTime(row.occurred_at),
    traceId: row.trace_id === "" ? null : row.trace_id,
    arm: row.arm,
    role: row.role,
    experimentName: row.experiment_name,
    experimentAttrs: (row.experiment_attrs ? JSON.parse(row.experiment_attrs) : {}) as Record<
      string,
      unknown
    >,
  }));
}

/** Whether ClickHouse holds a span of the trace. */
export async function traceHasSpans(db: Db, projectId: string, traceId: string): Promise<boolean> {
  const rows = await chRows<{ found: number }>(
    db,
    ch`SELECT 1 AS found FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id = ${traceId} LIMIT 1`,
  );
  return rows.length > 0;
}

/** `listComparedQueries`: the compared queries, most disagreements first. */
export async function comparedQueryRows(
  db: Db,
  projectId: string,
  window: ExperimentWindow,
  limit: number,
  keys: { query: string; exactOrder: string },
) {
  const mismatch = ch`(${jsonType(keys.exactOrder)} = 'Bool'
    AND JSONExtractBool(${ATTRS}, ${keys.exactOrder}) = 0)`;
  const withSelection = ch`experiment_selection_id IS NOT NULL AND ${mismatch}`;
  const withName = ch`${withSelection} AND experiment_name IS NOT NULL`;
  const rows = await chRows<{
    query: string;
    comparisons: number;
    mismatches: number;
    last_seen_at: string;
    mismatch_selection_id: string | null;
    mismatch_experiment_name: string | null;
  }>(
    db,
    ch`SELECT JSONExtractString(${ATTRS}, ${keys.query}) AS query, count() AS comparisons,
        countIf(${mismatch}) AS mismatches, max(occurred_at) AS last_seen_at,
        if(countIf(${withSelection}) = 0, NULL,
          argMaxIf(experiment_selection_id, occurred_at, ${withSelection})) AS mismatch_selection_id,
        if(countIf(${withName}) = 0, NULL,
          argMaxIf(experiment_name, occurred_at, ${withName})) AS mismatch_experiment_name
      FROM logs FINAL
      WHERE project_id = ${projectId} AND event_name = ${COMPARISON_EVENT}
        AND ${inLogWindow(window)} AND ${jsonType(keys.query)} = 'String'
      GROUP BY query
      ORDER BY mismatches DESC, comparisons DESC, query ASC
      LIMIT ${raw(String(limit))}`,
  );
  return rows.map((row) => ({
    query: row.query,
    comparisons: row.comparisons,
    mismatches: row.mismatches,
    lastSeenAt: fromChDateTime(row.last_seen_at),
    mismatchSelectionId: row.mismatch_selection_id,
    mismatchExperimentName: row.mismatch_experiment_name,
  }));
}

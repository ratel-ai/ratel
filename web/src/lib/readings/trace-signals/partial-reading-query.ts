import type { ClickHouseClient } from "@clickhouse/client";
import { analysisReadClient } from "@/lib/platform/clickhouse/analyzed";
import { type ChSql, ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import type {
  ModelFact,
  PartialFacts,
  StepFact,
} from "@/lib/readings/trace-signals/partial-reading";
import type { WindowDays } from "@/lib/readings/trace-signals/view";

/**
 * The spans behind a partial reading (`partial-reading.ts`): the runs (root
 * spans) that started in the window and every span under them, in ClickHouse:
 * one statement per part, each scoped to the project and its window.
 */

/** OpenTelemetry's error status. */
const STATUS_ERROR = 2;
const DAY_MS = 24 * 60 * 60_000;
/** Steps listed; the rest are rare and the table is a summary. */
const STEP_LIMIT = 30;
const MODEL_LIMIT = 10;

export async function loadPartialFacts(
  projectId: string,
  options: { now: Date; windowDays: WindowDays },
): Promise<PartialFacts> {
  const sinceAt = new Date(options.now.getTime() - options.windowDays * DAY_MS);
  const read = await analysisReadClient(projectId, sinceAt);
  return loadPartialFactsCh(read.client, projectId, sinceAt, read.analyzed());
}

/** The reads on ClickHouse (ADR-0025), with the analysis filter on the runs. */
async function loadPartialFactsCh(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  analyzed: ChSql | undefined,
): Promise<PartialFacts> {
  const runs = ch`
    run_roots AS (
      SELECT trace_id, duration_ms, status_code FROM spans FINAL
      WHERE project_id = ${projectId} AND parent_span_id IS NULL AND started_at >= ${since}
        ${analyzed ? ch`AND ${analyzed}` : ch``}
    ),
    run_spans AS (
      SELECT * FROM spans FINAL
      WHERE project_id = ${projectId} AND parent_span_id IS NOT NULL
        AND trace_id IN (SELECT trace_id FROM run_roots)
    )`;
  const [[t], steps, models] = await Promise.all([
    chRows<Record<string, unknown>>(
      client,
      ch`WITH ${runs}
        SELECT
          (SELECT count() FROM run_roots) AS runs,
          (SELECT count() FROM run_roots WHERE status_code <> ${STATUS_ERROR} AND trace_id NOT IN (
            SELECT trace_id FROM run_spans WHERE status_code = ${STATUS_ERROR})) AS completed_runs,
          (SELECT quantileExactInclusiveOrNull(0.95)(duration_ms) FROM run_roots) AS p95_run_ms,
          count() AS calls,
          countIf(status_code = ${STATUS_ERROR}) AS failed_calls,
          countIf(span_class = 'llm_call') AS model_calls,
          sumOrNullIf(toFloat64(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)),
            span_class = 'llm_call' AND (input_tokens IS NOT NULL OR output_tokens IS NOT NULL)) AS tokens
        FROM run_spans`,
    ),
    chRows<Record<string, unknown>>(
      client,
      ch`WITH ${runs},
        parents AS (SELECT DISTINCT trace_id, parent_span_id AS span_id FROM run_spans)
        SELECT s.name AS name,
          count() AS calls,
          countIf(s.status_code = ${STATUS_ERROR}) AS failed,
          countIf(p.span_id IS NULL) AS leaf_calls,
          quantileExactInclusive(0.95)(s.duration_ms) AS p95_ms
        FROM run_spans AS s
        LEFT JOIN parents AS p ON p.trace_id = s.trace_id AND p.span_id = s.span_id
        WHERE s.span_class <> 'llm_call'
        GROUP BY s.name
        ORDER BY calls DESC, name ASC
        LIMIT ${raw(String(STEP_LIMIT))}`,
    ),
    chRows<Record<string, unknown>>(
      client,
      ch`WITH ${runs}
        SELECT model,
          count() AS calls,
          sumOrNullIf(toFloat64(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)),
            input_tokens IS NOT NULL OR output_tokens IS NOT NULL) AS tokens
        FROM run_spans
        WHERE span_class = 'llm_call' AND model IS NOT NULL
        GROUP BY model
        ORDER BY calls DESC, model ASC
        LIMIT ${raw(String(MODEL_LIMIT))}`,
    ),
  ]);
  return {
    runs: int(t?.runs),
    completedRuns: int(t?.completed_runs),
    calls: int(t?.calls),
    failedCalls: int(t?.failed_calls),
    modelCalls: int(t?.model_calls),
    tokens: numOrNull(t?.tokens),
    p95RunMs: numOrNull(t?.p95_run_ms),
    steps: steps.map(toStep),
    models: models.map(toModel),
  };
}

function toStep(row: unknown): StepFact {
  const r = row as Record<string, unknown>;
  return {
    name: String(r.name),
    calls: int(r.calls),
    failed: int(r.failed),
    leafCalls: int(r.leaf_calls),
    p95Ms: numOrNull(r.p95_ms),
  };
}

function toModel(row: unknown): ModelFact {
  const r = row as Record<string, unknown>;
  return { model: String(r.model), calls: int(r.calls), tokens: numOrNull(r.tokens) };
}

function int(value: unknown): number {
  return numOrNull(value) ?? 0;
}

function numOrNull(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

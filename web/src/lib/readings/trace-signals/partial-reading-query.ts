import type { ClickHouseClient } from "@clickhouse/client";
import { sql } from "drizzle-orm";
import { andAnalyzedTrace } from "@/lib/platform/analysis-filter";
import { analysisReadClient } from "@/lib/platform/clickhouse/analyzed";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { getDb } from "@/lib/platform/db/client";
import type {
  ModelFact,
  PartialFacts,
  StepFact,
} from "@/lib/readings/trace-signals/partial-reading";
import type { WindowDays } from "@/lib/readings/trace-signals/view";

/**
 * The spans behind a partial reading (`partial-reading.ts`): the runs (root
 * spans) that started in the window and every span under them. Raw SQL, as
 * the other span aggregates: one statement per part, each scoped to the
 * project and its window through the `(project_id, started_at)` root index.
 */

export type PartialFactsDb = Pick<ReturnType<typeof getDb>, "execute">;

/** OpenTelemetry's error status. */
const STATUS_ERROR = 2;
const DAY_MS = 24 * 60 * 60_000;
/** Steps listed; the rest are rare and the table is a summary. */
const STEP_LIMIT = 30;
const MODEL_LIMIT = 10;

export async function loadPartialFacts(
  projectId: string,
  options: { now: Date; windowDays: WindowDays },
  db: PartialFactsDb = getDb(),
): Promise<PartialFacts> {
  const sinceAt = new Date(options.now.getTime() - options.windowDays * DAY_MS);
  const client = await analysisReadClient(projectId);
  if (client) return loadPartialFactsCh(client, projectId, sinceAt);
  const since = sinceAt.toISOString();
  const runs = sql`
    runs as (
      select trace_id, duration_ms, status_code from otel_spans
      where project_id = ${projectId} and parent_span_id is null and started_at >= ${since}
        ${await andAnalyzedTrace(projectId, sql`otel_spans.trace_id`)}
    ),
    spans as (
      select s.* from otel_spans s join (select distinct trace_id from runs) r using (trace_id)
      where s.project_id = ${projectId} and s.parent_span_id is not null
    )`;
  const [totals, steps, models] = await Promise.all([
    db.execute(sql`with ${runs}
      select
        (select count(*)::int from runs) as runs,
        (select count(*)::int from runs r where r.status_code <> ${STATUS_ERROR} and not exists (
          select 1 from spans s where s.trace_id = r.trace_id and s.status_code = ${STATUS_ERROR})) as completed_runs,
        (select percentile_cont(0.95) within group (order by duration_ms) from runs) as p95_run_ms,
        count(*)::int as calls,
        count(*) filter (where status_code = ${STATUS_ERROR})::int as failed_calls,
        count(*) filter (where span_class = 'llm_call')::int as model_calls,
        sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0))
          filter (where span_class = 'llm_call' and (input_tokens is not null or output_tokens is not null))::float8 as tokens
      from spans`),
    db.execute(sql`with ${runs},
      parents as (select distinct trace_id, parent_span_id as span_id from spans)
      select s.name,
        count(*)::int as calls,
        count(*) filter (where s.status_code = ${STATUS_ERROR})::int as failed,
        count(*) filter (where p.span_id is null)::int as leaf_calls,
        percentile_cont(0.95) within group (order by s.duration_ms) as p95_ms
      from spans s left join parents p on p.trace_id = s.trace_id and p.span_id = s.span_id
      where s.span_class <> 'llm_call'
      group by s.name
      order by 2 desc, 1 asc
      limit ${STEP_LIMIT}`),
    db.execute(sql`with ${runs}
      select model,
        count(*)::int as calls,
        sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0))
          filter (where input_tokens is not null or output_tokens is not null)::float8 as tokens
      from spans
      where span_class = 'llm_call' and model is not null
      group by model
      order by 2 desc, 1 asc
      limit ${MODEL_LIMIT}`),
  ]);
  const t = totals.rows[0] as Record<string, unknown> | undefined;
  return {
    runs: int(t?.runs),
    completedRuns: int(t?.completed_runs),
    calls: int(t?.calls),
    failedCalls: int(t?.failed_calls),
    modelCalls: int(t?.model_calls),
    tokens: numOrNull(t?.tokens),
    p95RunMs: numOrNull(t?.p95_run_ms),
    steps: steps.rows.map(toStep),
    models: models.rows.map(toModel),
  };
}

/** The same reads on ClickHouse (ADR-0025, stage 5), statement for statement. */
async function loadPartialFactsCh(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
): Promise<PartialFacts> {
  const runs = ch`
    run_roots AS (
      SELECT trace_id, duration_ms, status_code FROM spans FINAL
      WHERE project_id = ${projectId} AND parent_span_id IS NULL AND started_at >= ${since}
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

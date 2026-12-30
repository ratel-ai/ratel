import type { ClickHouseClient } from "@clickhouse/client";
import { ch, chRows, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";

/**
 * The trace reads of the agents (ADR-0025): the trace summary and score reads of the event
 * sources (`events/sources/traces.ts`, `scorers.ts`) and of the trace sweep's digest
 * (`routines/system/sweep.ts`), and the tool calls of its steady failures
 * (`routines/system/steady.ts`). They read `traces`, `scores` and `trace_events` with FINAL; the
 * scorers' names stay in Postgres. A percentile is `quantileExactInclusive`.
 */

/** The start of a time's window of `windowMs`, counted from the epoch as `to_timestamp(floor(…))`. */
function windowStart(column: string, windowMs: number) {
  const seconds = Math.trunc(windowMs / 1000);
  return raw(
    `toString(toDateTime(intDiv(toUnixTimestamp(${column}), ${seconds}) * ${seconds}, 'UTC'))`,
  );
}

/** Per project and window of traces that started in [from, to): counts, latency and cost. */
export async function traceWindowsCh(
  client: ClickHouseClient,
  projectIds: readonly string[],
  from: Date,
  to: Date,
  windowMs: number,
): Promise<
  {
    projectId: string;
    windowStart: Date;
    traces: number;
    errors: number;
    p50: number;
    p95: number;
    costUsd: number;
  }[]
> {
  if (projectIds.length === 0) return [];
  const rows = await chRows<{
    projectId: string;
    windowStart: string;
    traces: number;
    errors: number;
    p50: number;
    p95: number;
    costUsd: number;
  }>(
    client,
    ch`SELECT project_id AS projectId, ${windowStart("started_at", windowMs)} AS windowStart,
        count() AS traces, countIf(has_error) AS errors,
        quantileExactInclusive(0.5)(duration_ms) AS p50,
        quantileExactInclusive(0.95)(duration_ms) AS p95,
        toFloat64(sum(cost_usd)) AS costUsd
      FROM traces FINAL
      WHERE project_id IN ${[...projectIds]} AND started_at >= ${from} AND started_at < ${to}
      GROUP BY projectId, windowStart`,
  );
  return rows.map((row) => ({
    projectId: row.projectId,
    windowStart: fromChDateTime(row.windowStart),
    traces: Number(row.traces),
    errors: Number(row.errors),
    p50: Number(row.p50),
    p95: Number(row.p95),
    costUsd: Number(row.costUsd),
  }));
}

/** Per project, scorer and window of scores written in [from, to): counts and the mean. */
export async function scoreWindowsCh(
  client: ClickHouseClient,
  projectIds: readonly string[],
  from: Date,
  to: Date,
  windowMs: number,
): Promise<
  {
    projectId: string;
    scorerId: string;
    windowStart: Date;
    count: number;
    passed: number;
    failed: number;
    mean: number;
  }[]
> {
  if (projectIds.length === 0) return [];
  const rows = await chRows<{
    projectId: string;
    scorerId: string;
    windowStart: string;
    scoreCount: number;
    passedCount: number;
    failedCount: number;
    mean: number;
  }>(
    client,
    ch`SELECT project_id AS projectId, scorer_id AS scorerId,
        ${windowStart("scored_at", windowMs)} AS windowStart,
        count() AS scoreCount, countIf(passed) AS passedCount,
        countIf(NOT passed) AS failedCount, avg(value) AS mean
      FROM scores FINAL
      WHERE project_id IN ${[...projectIds]} AND scored_at >= ${from} AND scored_at < ${to}
      GROUP BY projectId, scorerId, windowStart`,
  );
  return rows.map((row) => ({
    projectId: row.projectId,
    scorerId: row.scorerId,
    windowStart: fromChDateTime(row.windowStart),
    count: Number(row.scoreCount),
    passed: Number(row.passedCount),
    failed: Number(row.failedCount),
    mean: Number(row.mean),
  }));
}

/** A project's traces that started in [start, end): count, errors, p95 and cost. */
export async function traceTotalsCh(
  client: ClickHouseClient,
  projectId: string,
  start: Date,
  end: Date,
): Promise<{ traces: number; errors: number; p95Ms: number | null; costUsd: number }> {
  const [row] = await chRows<{
    traces: number;
    errors: number;
    p95Ms: number | null;
    costUsd: number;
  }>(
    client,
    ch`SELECT count() AS traces, countIf(has_error) AS errors,
        if(count() = 0, NULL, quantileExactInclusive(0.95)(duration_ms)) AS p95Ms,
        toFloat64(sum(cost_usd)) AS costUsd
      FROM traces FINAL
      WHERE project_id = ${projectId} AND started_at >= ${start} AND started_at < ${end}`,
  );
  return {
    traces: Number(row?.traces ?? 0),
    errors: Number(row?.errors ?? 0),
    p95Ms: row?.p95Ms == null ? null : Number(row.p95Ms),
    costUsd: Number(row?.costUsd ?? 0),
  };
}

/**
 * The tools of a project's failing traces in [from, now) against [before, from): the clusters of
 * the sweep's digest, at least `minErrors` errors, the most errors first.
 */
export async function toolClustersCh(
  client: ClickHouseClient,
  projectId: string,
  { before, from, now }: { before: Date; from: Date; now: Date },
  { minErrors, samples, limit }: { minErrors: number; samples: number; limit: number },
): Promise<
  {
    tool: string;
    traces: number;
    errors: number;
    previousTraces: number;
    previousErrors: number;
    sampleTraceIds: string[];
  }[]
> {
  const rows = await chRows<{
    tool: string;
    traces: number;
    errors: number;
    previousTraces: number;
    previousErrors: number;
    sample: string[];
  }>(
    client,
    ch`SELECT tool,
        countIf(started_at >= ${from}) AS traces,
        countIf(started_at >= ${from} AND has_error) AS errors,
        countIf(started_at < ${from}) AS previousTraces,
        countIf(started_at < ${from} AND has_error) AS previousErrors,
        arraySlice(arrayMap(x -> x.2, arrayReverseSort(x -> x.1,
          groupArrayIf((started_at, trace_id), started_at >= ${from} AND has_error))),
          1, ${raw(String(Math.trunc(samples)))}) AS sample
      FROM traces FINAL ARRAY JOIN tools AS tool
      WHERE project_id = ${projectId} AND started_at >= ${before} AND started_at < ${now}
      GROUP BY tool
      HAVING errors >= ${raw(String(Math.trunc(minErrors)))}
      ORDER BY errors DESC, tool
      LIMIT ${raw(String(Math.trunc(limit)))}`,
  );
  return rows.map((row) => ({
    tool: row.tool,
    traces: Number(row.traces),
    errors: Number(row.errors),
    previousTraces: Number(row.previousTraces),
    previousErrors: Number(row.previousErrors),
    sampleTraceIds: row.sample,
  }));
}

/**
 * The tools whose calls failed on at least `minDays` UTC days in [from, now) and again in
 * [recent, now), with at least `minErrors` failed calls and a share of `minShare`: the most failed
 * calls first. The calls are those of `get_tool_call_stats`.
 */
export async function steadyToolFailuresCh(
  client: ClickHouseClient,
  projectId: string,
  { from, recent, now }: { from: Date; recent: Date; now: Date },
  limits: { minDays: number; minErrors: number; minShare: number; samples: number; limit: number },
): Promise<{ tool: string; calls: number; errors: number; sampleTraceIds: string[] }[]> {
  const rows = await chRows<{ tool: string; calls: number; errors: number; sample: string[] }>(
    client,
    ch`SELECT assumeNotNull(tool_id) AS tool, count() AS calls,
        countIf(type = 'invoke_error') AS errors,
        arraySlice(arrayDistinct(arrayMap(x -> x.2, arrayReverseSort(x -> x.1,
          groupArrayIf((event_time, assumeNotNull(trace_id)),
            type = 'invoke_error' AND trace_id IS NOT NULL)))),
          1, ${raw(String(Math.trunc(limits.samples)))}) AS sample
      FROM trace_events FINAL
      WHERE project_id = ${projectId} AND type IN ('invoke_end', 'invoke_error')
        AND tool_id IS NOT NULL AND event_time >= ${from} AND event_time < ${now}
      GROUP BY tool
      HAVING errors >= ${limits.minErrors} AND errors >= calls * ${limits.minShare}
        AND uniqExactIf(toDate(event_time, 'UTC'), type = 'invoke_error') >= ${limits.minDays}
        AND countIf(type = 'invoke_error' AND event_time >= ${recent}) > 0
      ORDER BY errors DESC, tool
      LIMIT ${raw(String(Math.trunc(limits.limit)))}`,
  );
  return rows.map((row) => ({
    tool: row.tool,
    calls: Number(row.calls),
    errors: Number(row.errors),
    sampleTraceIds: row.sample,
  }));
}

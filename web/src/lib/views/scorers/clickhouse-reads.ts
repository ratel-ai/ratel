import type { ClickHouseClient } from "@clickhouse/client";
import {
  and,
  type ChSql,
  ch,
  chRows,
  fromChDateTime,
  or,
  param,
  raw,
} from "@/lib/platform/clickhouse/read-sql";
import { traceFilterCondition } from "@/lib/synthesis/traces/clickhouse/trace-filter-sql";
import { readsOf } from "./config";
import type { Scorer, ScorerDefinition, ScorerTarget, ScorerTrace } from "./types";

/**
 * The scorer reads of trace data on ClickHouse (ADR-0025), for `traces.ts`, `store.ts` and
 * `sweep.ts`. They read the tables `traces`, `spans` and `scores` with FINAL. The scorers
 * themselves, their cursors and the turn ledger stay in Postgres: the caller reads them there and
 * gives what it read.
 */

/** A time of Postgres as ClickHouse text (`chTime`), as a `DateTime64(6)` parameter. */
function at(text: string): ChSql {
  return ch`${param(text, "DateTime64(6, 'UTC')")}`;
}

/**
 * The scores that these scorers gave as they are now: a scorer that changed asks another question, and
 * a judge that reads the tool calls gives other answers. Undefined without a scorer.
 */
export function sameScorerCh(
  scorers: readonly (ScorerDefinition & Pick<Scorer, "id" | "updatedAt">)[],
): ChSql | undefined {
  return or(
    ...scorers.map((scorer) => {
      const reads = raw(readsOf(scorer) === "tool_calls" ? "=" : "!=");
      return ch`(scorer_id = ${scorer.id} AND trace_started_at >= ${scorer.updatedAt}
        AND judge_reads ${reads} 'tool_calls')`;
    }),
  );
}

/** Whether a scorer takes a trace: the scorer's filter, and its tasks by `trace_tasks`. */
export function targetConditionCh(projectId: string, { filter, tasks }: ScorerTarget): ChSql {
  const condition = traceFilterCondition(projectId, filter);
  if (tasks === null) return condition ?? raw("true");
  if (tasks.length === 0) return raw("false");
  return and(condition, ofTasksCh(projectId, tasks)) ?? raw("true");
}

/** The traces of these tasks' turns, as `trace_tasks` holds them. */
export function ofTasksCh(projectId: string, tasks: readonly string[]): ChSql {
  return ch`trace_id IN (SELECT trace_id FROM trace_tasks FINAL
    WHERE project_id = ${projectId} AND hasAny(tasks, ${[...tasks]}))`;
}

/** Of these traces, the ones a turn of these tasks holds (`trace_tasks`). */
export async function tracesOfTasksCh(
  client: ClickHouseClient,
  projectId: string,
  tasks: readonly string[],
  traceIds: readonly string[],
): Promise<Set<string>> {
  if (tasks.length === 0 || traceIds.length === 0) return new Set();
  const rows = await chRows<{ trace_id: string }>(
    client,
    ch`SELECT trace_id FROM trace_tasks FINAL
      WHERE project_id = ${projectId} AND hasAny(tasks, ${[...tasks]})
        AND trace_id IN ${[...traceIds]}`,
  );
  return new Set(rows.map((row) => row.trace_id));
}

type TraceRow = {
  trace_id: string;
  started_text: string;
  duration_ms: number;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
  has_error: boolean;
  models: string[];
  tools: string[];
  agents: string[];
  mcp_servers: string[];
  service_name: string | null;
  environment: string | null;
};

/**
 * The traces `where` keeps, in `tail`'s order, with the attributes of
 * each one's representative span (the root, else the first span).
 */
export async function scorerTracesCh(
  client: ClickHouseClient,
  projectId: string,
  where: ChSql,
  tail: ChSql,
): Promise<ScorerTrace[]> {
  const rows = await chRows<TraceRow>(
    client,
    ch`SELECT trace_id, toString(started_at) AS started_text, duration_ms, cost_usd, input_tokens,
        output_tokens, has_error, models, tools, agents, mcp_servers, service_name, environment
      FROM traces FINAL
      WHERE project_id = ${projectId} AND ${where}
      ${tail}`,
  );
  if (rows.length === 0) return [];
  const roots = await chRows<{ trace_id: string; attributes_json: string }>(
    client,
    ch`SELECT trace_id,
        argMin(attributes_json, (parent_span_id IS NOT NULL, started_at, span_id)) AS attributes_json
      FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${rows.map((row) => row.trace_id)}
      GROUP BY trace_id`,
  );
  const attributes = new Map(roots.map((row) => [row.trace_id, row.attributes_json]));
  return rows.map((row) => {
    const json = attributes.get(row.trace_id);
    return {
      traceId: row.trace_id,
      startedAt: fromChDateTime(row.started_text),
      durationMs: Number(row.duration_ms),
      costUsd: Number(row.cost_usd),
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      error: Boolean(row.has_error),
      models: row.models,
      tools: row.tools,
      agents: row.agents,
      mcpServers: row.mcp_servers,
      service: row.service_name,
      environment: row.environment,
      attributes: json ? (JSON.parse(json) as Record<string, unknown>) : {},
    };
  });
}

/** How many traces that started at or after `since` a scorer takes (`countMatchingTraces`). */
export async function countMatchingTracesCh(
  client: ClickHouseClient,
  projectId: string,
  target: ScorerTarget,
  since: Date,
): Promise<number> {
  const [row] = await chRows<{ n: number }>(
    client,
    ch`SELECT count() AS n FROM traces FINAL
      WHERE project_id = ${projectId} AND started_at >= ${since}
        AND ${targetConditionCh(projectId, target)}`,
  );
  return Number(row?.n ?? 0);
}

/** What the sweep read of one scorer in Postgres, as ClickHouse times (`chTime`). */
export interface SweepCursor {
  cursorAt: string;
  cursorTraceId: string;
  createdAt: string;
  now: string;
  settled: string;
  /** Null: no signal run placed the tasks of any trace yet. Undefined: the scorer has no tasks. */
  placed?: string | null;
}

/** The place of a trace in the order of the sweep: its `updated_at` as ClickHouse text, and its id. */
export type SweepPosition = readonly [updatedAt: string, traceId: string];

/**
 * The last trace of each project that a sweep can take now: of all that settled, and of those whose
 * tasks are placed too. One read for every project, so the sweep reads no slice for a scorer whose
 * cursor is there already. A project without a settled trace has no entry. Without `FINAL`: an older
 * version of a trace can only name a later place, which costs one empty slice.
 */
export async function lastSweepPositionsCh(
  client: ClickHouseClient,
  projects: readonly { projectId: string; placed: string | null }[],
  settled: string,
): Promise<Map<string, { settled: SweepPosition; placed: SweepPosition }>> {
  const ids = projects.map(({ projectId }) => projectId);
  const placed = projects.map((project) => project.placed ?? "1970-01-01 00:00:00");
  const rows = await chRows<{
    projectId: string;
    settledAt: string;
    settledId: string;
    placedAt: string;
    placedId: string;
  }>(
    client,
    ch`SELECT projectId, toString(tupleElement(s, 1)) AS settledAt, tupleElement(s, 2) AS settledId,
        toString(tupleElement(p, 1)) AS placedAt, tupleElement(p, 2) AS placedId
      FROM (
        SELECT project_id AS projectId, max((updated_at, trace_id)) AS s,
          maxIf((updated_at, trace_id), updated_at <
            ${param(placed, "Array(DateTime64(6, 'UTC'))")}[indexOf(${param(ids, "Array(String)")}, project_id)]) AS p
        FROM traces
        WHERE project_id IN ${ids} AND updated_at < ${at(settled)}
        GROUP BY project_id
      )`,
  );
  return new Map(
    rows.map((row) => [
      row.projectId,
      { settled: [row.settledAt, row.settledId], placed: [row.placedAt, row.placedId] },
    ]),
  );
}

/**
 * The slice of the sweep (`sweepOneBatch`) on ClickHouse: the traces after the cursor that
 * settled, in cursor order. `matches` is the scorer's filter and receipt bound only: the caller
 * adds its tasks, which are read in Postgres.
 */
export async function sweepSliceCh(
  client: ClickHouseClient,
  projectId: string,
  filter: ScorerTarget["filter"],
  cursor: SweepCursor,
  holdMs: number,
  limit: number,
): Promise<{ trace_id: string; updated_at: string; recent: boolean; matches: boolean }[]> {
  if (cursor.placed === null) return [];
  const condition = traceFilterCondition(projectId, filter);
  const rows = await chRows<{
    trace_id: string;
    updated_text: string;
    recent: boolean;
    matches: boolean | null;
  }>(
    client,
    ch`SELECT trace_id, toString(updated_at) AS updated_text,
        updated_at > ${at(cursor.now)} - toIntervalMillisecond(${raw(String(Math.trunc(holdMs)))}) AS recent,
        (spans_max_received_at >= ${at(cursor.createdAt)} AND ${condition ?? raw("true")}) AS matches
      FROM traces FINAL
      WHERE project_id = ${projectId}
        AND (updated_at, trace_id) > (${at(cursor.cursorAt)}, ${cursor.cursorTraceId})
        AND updated_at < ${at(cursor.settled)}
        ${cursor.placed === undefined ? raw("") : ch`AND updated_at < ${at(cursor.placed)}`}
      ORDER BY updated_at, trace_id
      LIMIT ${raw(String(Math.trunc(limit)))}`,
  );
  return rows.map((row) => ({
    trace_id: row.trace_id,
    // The cursor goes back into a Postgres timestamptz: the text says it is UTC.
    updated_at: `${row.updated_text}+00`,
    recent: Boolean(row.recent),
    matches: row.matches === true || (row.matches as unknown) === 1,
  }));
}

type SummaryRow = { scored: number; passRate: number | null; average: number | null };

const SUMMARY = raw(`toInt64(count()) AS scored,
  avg(multiIf(passed, 1., NOT passed, 0., NULL)) AS passRate,
  avg(value) AS average`);

function summaryOf(row: SummaryRow): SummaryRow {
  return {
    scored: Number(row.scored),
    passRate: row.passRate === null ? null : Number(row.passRate),
    average: row.average === null ? null : Number(row.average),
  };
}

/** Per scorer, its results (`scorerSummaries`). */
export async function scorerSummariesCh(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  taskId: string | undefined,
): Promise<
  { scorerId: string; scored: number; passRate: number | null; average: number | null }[]
> {
  const rows = await chRows<SummaryRow & { scorerId: string }>(
    client,
    ch`SELECT scorer_id AS scorerId, ${SUMMARY}
      FROM scores FINAL
      WHERE project_id = ${projectId} AND trace_started_at >= ${since}
        ${taskId === undefined ? raw("") : ch`AND ${ofTasksCh(projectId, [taskId])}`}
      GROUP BY scorer_id`,
  );
  return rows.map((row) => ({ scorerId: row.scorerId, ...summaryOf(row) }));
}

/** One scorer's results per UTC day (`scorerTrend`). */
export async function scorerTrendCh(
  client: ClickHouseClient,
  projectId: string,
  scorerId: string,
  since: Date,
  taskId: string | undefined,
): Promise<{ day: string; scored: number; passRate: number | null; average: number | null }[]> {
  const rows = await chRows<SummaryRow & { day: string }>(
    client,
    ch`SELECT formatDateTime(trace_started_at, '%Y-%m-%d', 'UTC') AS day, ${SUMMARY}
      FROM scores FINAL
      WHERE project_id = ${projectId} AND scorer_id = ${scorerId}
        AND trace_started_at >= ${since}
        ${taskId === undefined ? raw("") : ch`AND ${ofTasksCh(projectId, [taskId])}`}
      GROUP BY day
      ORDER BY day`,
  );
  return rows.map((row) => ({ day: row.day, ...summaryOf(row) }));
}

type ScoreRow = {
  scorer_id: string;
  trace_id: string;
  started_text: string;
  scored_text: string;
  value: number;
  passed: boolean | null;
  confidence: number | null;
};

/** The scores `where` keeps, in `tail`'s order. */
export async function scoresCh(
  client: ClickHouseClient,
  projectId: string,
  where: ChSql,
  tail: ChSql = raw(""),
): Promise<
  {
    scorerId: string;
    traceId: string;
    traceStartedAt: Date;
    scoredAt: Date;
    value: number;
    passed: boolean | null;
    confidence: number | null;
  }[]
> {
  const rows = await chRows<ScoreRow>(
    client,
    ch`SELECT scorer_id, trace_id, toString(trace_started_at) AS started_text,
        toString(scored_at) AS scored_text, value, passed, confidence
      FROM scores FINAL
      WHERE project_id = ${projectId} AND ${where}
      ${tail}`,
  );
  return rows.map((row) => ({
    scorerId: row.scorer_id,
    traceId: row.trace_id,
    traceStartedAt: fromChDateTime(row.started_text),
    scoredAt: fromChDateTime(row.scored_text),
    value: Number(row.value),
    passed: row.passed === null ? null : Boolean(row.passed),
    confidence: row.confidence === null ? null : Number(row.confidence),
  }));
}

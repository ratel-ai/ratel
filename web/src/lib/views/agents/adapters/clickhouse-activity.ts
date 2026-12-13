import type { ClickHouseClient } from "@clickhouse/client";
import type { AgentWindow } from "../domain/types";
import type { AgentActivitySource, AgentHandoffRow, AgentStatsRow } from "../ports/store";

/**
 * The agents activity over ClickHouse (RTL-17, ADR-0025 stage 5): the same rows as
 * `postgresAgentActivity` in `drizzle-store.ts`, from the tables `spans` and `traces`.
 *
 * Rules, as in Postgres:
 * - A run is one agent's spans in one trace. Its latency is from its first span's start to its last
 *   span's end; it failed when one of its spans has status 2 or an `error.type` attribute.
 * - A merged key reads as its target before the spans are grouped, so runs and percentiles are exact.
 * - A handoff counts its `invoke_agent` spans, else the traces it happened in. A merge that joins
 *   both ends leaves no edge.
 * - The environment filter keeps the traces of that environment that started at most a day before
 *   the window.
 * - p95 is `quantileExactInclusive`: the linear interpolation of Postgres' `percentile_cont`.
 *
 * Dedupe: each table is a `ReplacingMergeTree(version, is_deleted)`, so each read uses `FINAL`.
 * It keeps the newest version of each key and drops a key whose newest row is a delete (a span
 * whose start moved to another day). A `GROUP BY` of the span key with `argMax` would be the other
 * way; `FINAL` reads fewer columns twice and was faster on 2.5 million spans (see the PR). The
 * partition (month of `started_at`) is a function of the sorting key, so no key spans two
 * partitions and `do_not_merge_across_partitions_select_final` is safe.
 *
 * Scope: each query names one project in its `WHERE`, on the first column of the sorting key.
 * The process's own client reads (as the dual write does), not the RQL user: these queries are
 * ours, not a user's.
 */

const MAX_AGENTS = 200;
const MAX_HANDOFFS = 500;
const MAX_ENVIRONMENTS = 50;
const DAY_MS = 86_400_000;
const DAY_US = 86_400_000_000;

/** The settings of each read: a limit below the page's own, and `FINAL` merged per partition. */
const READ_SETTINGS = {
  max_execution_time: 10,
  do_not_merge_across_partitions_select_final: 1,
} as const;

/** The activity rows from ClickHouse: three queries at once (list with days, handoffs, environments). */
export function clickHouseAgentActivity(client: ClickHouseClient): AgentActivitySource {
  return async (projectId, window, merges) => {
    const params = queryParams(projectId, window, merges);
    const read = <T>(query: string) => rowsOf<T>(client, query, params);
    const [stats, handoffs, environments] = await Promise.all([
      read<StatsRow>(statsQuery(window)),
      read<AgentHandoffRow>(handoffsQuery(window)),
      read<{ name: string }>(ENVIRONMENTS_QUERY),
    ]);
    return {
      agents: stats.map(toStatsRow),
      handoffs: handoffs.map((row) => ({ ...row, count: Number(row.count) })),
      daily: stats.flatMap((row) => {
        const [days, counts] = row.days;
        return days.map((day, at) => ({
          key: row.key,
          day: Number(day),
          count: Number(counts[at]),
        }));
      }),
      environments: environments.map((row) => row.name),
    };
  };
}

// — Queries ————————————————————————————————————————————————————————————————————

/**
 * One row per agent after merges: runs, failed runs, cost, p95 run latency, first and last seen,
 * and its runs per window day (`days`, pairs of day and count; a run's day is its first span's).
 */
function statsQuery(window: AgentWindow): string {
  return `
    SELECT agent AS key,
      count() AS calls,
      countIf(failed) AS errors,
      toFloat64(sum(cost)) AS cost_usd,
      quantileExactInclusive(0.95)(duration_ms) AS p95_ms,
      toUnixTimestamp64Milli(min(first_seen_at)) AS first_ms,
      toUnixTimestamp64Milli(max(last_seen_at)) AS last_ms,
      sumMap([day], [toUInt64(1)]) AS days
    FROM (
      SELECT agent, trace_id,
        max(failed) AS failed,
        sum(cost_usd) AS cost,
        dateDiff('microsecond', min(started_at), max(ended_at)) / 1000 AS duration_ms,
        min(started_at) AS first_seen_at,
        max(started_at) AS last_seen_at,
        intDiv(dateDiff('microsecond', {since:DateTime64(6, 'UTC')}, min(started_at)), ${DAY_US}) AS day
      FROM (
        SELECT ${mergedKey("agent_key")} AS agent, trace_id, cost_usd, started_at, ended_at,
          status_code = 2 OR mapContains(attributes, 'error.type') AS failed
        FROM spans FINAL
        WHERE ${agentSpans(window)}
      )
      GROUP BY agent, trace_id
    )
    GROUP BY agent
    ORDER BY calls DESC, key
    LIMIT ${MAX_AGENTS}`;
}

/** One edge per caller and callee after merges, from the spans with a caller only. */
function handoffsQuery(window: AgentWindow): string {
  return `
    SELECT from_key, to_key, if(invocations > 0, invocations, traces) AS count
    FROM (
      SELECT caller AS from_key, agent AS to_key, sum(invocations) AS invocations, count() AS traces
      FROM (
        SELECT ${mergedKey("agent_key")} AS agent, ${mergedKey("caller_agent_key")} AS caller, trace_id,
          countIf(operation_name = 'invoke_agent') AS invocations
        FROM spans FINAL
        WHERE ${agentSpans(window)} AND caller_agent_key IS NOT NULL
        GROUP BY agent, caller, trace_id
      )
      WHERE caller != agent
      GROUP BY caller, agent
    )
    ORDER BY count DESC, from_key, to_key
    LIMIT ${MAX_HANDOFFS}`;
}

/** Every environment of the window's traces that ran an agent; the window's `environment` is ignored. */
const ENVIRONMENTS_QUERY = `
  SELECT DISTINCT assumeNotNull(t.environment) AS name
  FROM traces AS t FINAL
  WHERE t.project_id = {projectId:String}
    AND t.started_at >= {since:DateTime64(6, 'UTC')} AND t.started_at < {until:DateTime64(6, 'UTC')}
    AND t.environment IS NOT NULL AND notEmpty(t.agents)
  ORDER BY name
  LIMIT ${MAX_ENVIRONMENTS}`;

/** The window's agent spans of the project; one environment's traces when the window names one. */
function agentSpans(window: AgentWindow): string {
  const environment = window.environment
    ? ` AND trace_id IN (
        SELECT trace_id FROM traces FINAL
        WHERE project_id = {projectId:String} AND environment = {environment:String}
          AND started_at >= {environmentSince:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}
      )`
    : "";
  return `project_id = {projectId:String} AND agent_key IS NOT NULL
    AND started_at >= {since:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}${environment}`;
}

/** A key column read through the merges: `transform` maps each source key to its target. */
function mergedKey(column: "agent_key" | "caller_agent_key"): string {
  return `transform(assumeNotNull(${column}), {mergeFrom:Array(String)}, {mergeTo:Array(String)}, assumeNotNull(${column}))`;
}

// — Helpers ——————————————————————————————————————————————————————————————————

interface StatsRow {
  key: string;
  calls: string | number;
  errors: string | number;
  cost_usd: number | null;
  p95_ms: number | null;
  first_ms: string | number;
  last_ms: string | number;
  /** Two arrays of the same length: the days and their runs. */
  days: [(string | number)[], (string | number)[]];
}

function queryParams(
  projectId: string,
  window: AgentWindow,
  merges: ReadonlyMap<string, string>,
): Record<string, unknown> {
  return {
    projectId,
    since: chTime(window.since),
    until: chTime(window.until),
    environment: window.environment ?? "",
    environmentSince: chTime(new Date(window.since.getTime() - DAY_MS)),
    mergeFrom: [...merges.keys()],
    mergeTo: [...merges.values()],
  };
}

async function rowsOf<T>(
  client: ClickHouseClient,
  query: string,
  params: Record<string, unknown>,
): Promise<T[]> {
  const result = await client.query({
    query,
    query_params: params,
    format: "JSONEachRow",
    clickhouse_settings: READ_SETTINGS,
  });
  return (await result.json()) as T[];
}

function toStatsRow(row: StatsRow): AgentStatsRow {
  return {
    key: row.key,
    calls: Number(row.calls),
    errors: Number(row.errors),
    cost_usd: row.cost_usd,
    p95_ms: row.p95_ms,
    first_seen_at: new Date(Number(row.first_ms)),
    last_seen_at: new Date(Number(row.last_ms)),
  };
}

/** A time as a ClickHouse `DateTime64(6, 'UTC')` parameter. */
function chTime(at: Date): string {
  return at.toISOString().replace("T", " ").replace("Z", "");
}

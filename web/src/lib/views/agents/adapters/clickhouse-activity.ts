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
 * - At most 200 agents (busiest first), 500 handoffs and 5,000 agent days, cut as Postgres cuts them.
 *
 * One scan: the list, the runs per day and the handoffs come from one read of the window's spans.
 * Each run keeps its callers, and the agent's row sums them. Most of the read is the `error.type`
 * rule, which reads the keys of each span's `attributes` (`attributes.keys`, not the values).
 *
 * Dedupe: each table is a `ReplacingMergeTree(version, is_deleted)`, so each read uses `FINAL`.
 * It keeps the newest version of each key and drops a key whose newest row is a delete (a span
 * whose start moved to another day). A `GROUP BY` of the span key with `argMax` is the other way;
 * it was 3 times slower on 2.5 million spans. The partition (month of `started_at`) is a function
 * of the sorting key, so no key is in two partitions, and
 * `do_not_merge_across_partitions_select_final` is safe.
 *
 * Scope: each query names one project in its `WHERE`, on the first column of the sorting key.
 * The process's own client reads (as the dual write does), not the RQL user: these queries are
 * ours, not a user's.
 */

const MAX_AGENTS = 200;
const MAX_HANDOFFS = 500;
const MAX_DAILY_ROWS = 5_000;
const MAX_ENVIRONMENTS = 50;
/** The agents the scan returns before the cut to {@link MAX_AGENTS}: the handoffs need them all. */
const MAX_SCANNED_AGENTS = 10_000;
const DAY_MS = 86_400_000;
const DAY_US = 86_400_000_000;

/** The settings of each read: a limit, and `FINAL` merged per partition. */
const READ_SETTINGS = {
  max_execution_time: 10,
  do_not_merge_across_partitions_select_final: 1,
} as const;

/** The activity rows from ClickHouse: two queries at once, the agents and the environments. */
export function clickHouseAgentActivity(client: ClickHouseClient): AgentActivitySource {
  return async (projectId, window, merges) => {
    const params = queryParams(projectId, window, merges);
    const read = <T>(query: string) => rowsOf<T>(client, query, params);
    const [agents, environments] = await Promise.all([
      read<AgentScanRow>(agentsQuery(window)),
      read<{ name: string }>(ENVIRONMENTS_QUERY),
    ]);
    return {
      agents: agents.slice(0, MAX_AGENTS).map(toStatsRow),
      handoffs: handoffsOf(agents),
      daily: dailyOf(agents),
      environments: environments.map((row) => row.name),
    };
  };
}

// — Queries ————————————————————————————————————————————————————————————————————

/**
 * One row per agent after merges, busiest first: runs, failed runs, cost, p95 run latency, first
 * and last seen; its runs per window day (`days`: the days and their runs; a run's day is its first
 * span's); and its callers (`caller_traces`: the runs with a span of that caller, and
 * `caller_invocations`: the `invoke_agent` spans of that caller).
 */
function agentsQuery(window: AgentWindow): string {
  return `
    SELECT agent AS key,
      count() AS calls,
      countIf(failed) AS errors,
      toFloat64(sum(cost)) AS cost_usd,
      quantileExactInclusive(0.95)(duration_ms) AS p95_ms,
      toUnixTimestamp64Milli(min(first_seen_at)) AS first_ms,
      toUnixTimestamp64Milli(max(last_seen_at)) AS last_ms,
      sumMap([day], [toUInt64(1)]) AS days,
      sumMap(callers, arrayWithConstant(length(callers), toUInt64(1))) AS caller_traces,
      sumMap(invokers, arrayWithConstant(length(invokers), toUInt64(1))) AS caller_invocations
    FROM (
      SELECT agent, trace_id,
        max(failed) AS failed,
        sum(cost_usd) AS cost,
        dateDiff('microsecond', min(started_at), max(ended_at)) / 1000 AS duration_ms,
        min(started_at) AS first_seen_at,
        max(started_at) AS last_seen_at,
        intDiv(dateDiff('microsecond', {since:DateTime64(6, 'UTC')}, min(started_at)), ${DAY_US}) AS day,
        arrayDistinct(groupArrayIf(caller, handoff)) AS callers,
        groupArrayIf(caller, handoff AND operation_name = 'invoke_agent') AS invokers
      FROM (
        SELECT ${mergedKey("agent_key")} AS agent, ${mergedKey("caller_agent_key")} AS caller,
          caller_agent_key IS NOT NULL AND caller != agent AS handoff,
          trace_id, operation_name, cost_usd, started_at, ended_at,
          status_code = 2 OR has(attributes.keys, 'error.type') AS failed
        FROM spans FINAL
        WHERE ${agentSpans(window)}
      )
      GROUP BY agent, trace_id
    )
    GROUP BY agent
    ORDER BY calls DESC, key
    LIMIT ${MAX_SCANNED_AGENTS}`;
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

/** A map of `sumMap`: its keys and their sums, in two arrays of the same length. */
type SumMap = [(string | number)[], (string | number)[]];

interface AgentScanRow {
  key: string;
  calls: string | number;
  errors: string | number;
  cost_usd: number | null;
  p95_ms: number | null;
  first_ms: string | number;
  last_ms: string | number;
  days: SumMap;
  caller_traces: SumMap;
  caller_invocations: SumMap;
}

/** The handoffs into each agent: `invoke_agent` spans, else traces; busiest first, then by keys. */
function handoffsOf(agents: readonly AgentScanRow[]): AgentHandoffRow[] {
  const edges = agents.flatMap((agent) => {
    const invocations = new Map(pairsOf(agent.caller_invocations));
    return pairsOf(agent.caller_traces).map(([caller, traces]) => {
      const invoked = invocations.get(caller) ?? 0;
      return { from_key: caller, to_key: agent.key, count: invoked > 0 ? invoked : traces };
    });
  });
  return edges
    .sort(
      (a, b) => b.count - a.count || byText(a.from_key, b.from_key) || byText(a.to_key, b.to_key),
    )
    .slice(0, MAX_HANDOFFS);
}

/** The runs per agent and day, by key and day, as Postgres cuts them. */
function dailyOf(agents: readonly AgentScanRow[]) {
  return agents
    .flatMap((agent) =>
      pairsOf(agent.days).map(([day, count]) => ({ key: agent.key, day: Number(day), count })),
    )
    .sort((a, b) => byText(a.key, b.key) || a.day - b.day)
    .slice(0, MAX_DAILY_ROWS);
}

function pairsOf([keys, values]: SumMap): [string, number][] {
  return keys.map((key, at) => [String(key), Number(values[at])]);
}

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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

function toStatsRow(row: AgentScanRow): AgentStatsRow {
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

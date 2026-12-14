import type { ClickHouseClient } from "@clickhouse/client";
import {
  AGENT_RUN_ROLLUP_COVERAGE_TABLE,
  AGENT_RUN_ROLLUP_TABLE,
  markedTraceDays,
} from "@/lib/platform/clickhouse/agent-run-rollup";
import { chTime, mergedKey, mergeParams, readRows } from "../../project-entities/clickhouse-read";
import type { AgentWindow } from "../domain/types";
import type { AgentActivitySource, AgentHandoffRow, AgentStatsRow } from "../ports/store";

/**
 * The agents activity over ClickHouse (RTL-17, ADR-0025 stage 5, ADR-0029): the same rows as
 * `postgresAgentActivity` in `drizzle-store.ts`, from the agent run rollup and the tables `spans`
 * and `traces`.
 *
 * Rules, as in Postgres:
 * - A run is one agent's spans in one trace. Its latency is from its first span's start to its last
 *   span's end; it failed when one of its spans has status 2 or an `error.type` attribute
 *   (`spans.is_error`, or the same rule on the attribute keys in the span read).
 * - A merged key reads as its target before the runs are grouped, so runs and percentiles are exact.
 * - A handoff counts its `invoke_agent` spans, else the traces it happened in. A merge that joins
 *   both ends leaves no edge.
 * - The environment filter keeps the traces of that environment that started at most a day before
 *   the window.
 * - p95 is `quantileExactInclusive`: the linear interpolation of Postgres' `percentile_cont`.
 * - At most 200 agents (busiest first), 500 handoffs and 5,000 agent days, cut as Postgres cuts them.
 *
 * Two reads give the same rows:
 * - The rollup read (ADR-0029), when the rollup covers the window (`agent_run_rollup_coverage`).
 *   The rollup holds one piece per trace, UTC day and agent, with the span figures a run needs: the
 *   first and last span start, the last span end, failed, cost, callers and invocations. A piece
 *   whose first and last start are in the window has all its spans in it, and one whose spans all
 *   start outside it has none. Only a piece across an edge of the window (a run that goes on over
 *   the window's start or end) needs its spans. So the read takes the rollup's pieces inside the
 *   window, and the spans of the window for the traces that need them: a piece across an edge, or a
 *   trace-day marked since its build. The pieces of a run (its days) then group into the run.
 * - The span read, otherwise: one scan of the window's spans.
 *
 * The traces read from the spans: a first query lists them, and the read gets the list in its
 * text. So both parts of the read use the same list: a trace is read from the rollup or from the
 * spans, never both. Marks are a table of their own, so a mark written after the list does not hide
 * the trace's build: the read sees that trace as it was when the list was made (a read before that
 * write). A trace built again between the list and the read (its mark was in the list) is read
 * from the spans. One case is left: a trace that is built again in those milliseconds, with no mark
 * in the list and a new piece across an edge, misses that piece in this one read. A list longer
 * than {@link MAX_SPAN_TRACES} (a day written again by the reconcile) falls back to the span read.
 *
 * One scan: the list, the runs per day and the handoffs come from one query. Each run keeps its
 * callers, and the agent's row sums them.
 *
 * Dedupe: each table is a `ReplacingMergeTree(version, is_deleted)`, so each read uses `FINAL`. It
 * keeps the newest version of each key and drops a key whose newest row is a delete. A `GROUP BY`
 * of the span key with `argMax` is the other way; it was 3 times slower on 2.5 million spans. The
 * partition (month of the day) is a function of the sorting key, so no key is in two partitions,
 * and `do_not_merge_across_partitions_select_final` is safe.
 *
 * Scope: each query names one project in its `WHERE`, on the first column of the sorting key.
 * The process's own client reads (as the dual write does), not the RQL user: these queries are
 * ours, not a user's.
 */

/** Which read answers: the rollup when it covers the window (`auto`), the spans (`spans`), or the rollup or an error (`rollup`). */
export type ActivityRead = "auto" | "spans" | "rollup";

export interface ClickHouseActivityOptions {
  read?: ActivityRead;
}

const MAX_AGENTS = 200;
const MAX_HANDOFFS = 500;
const MAX_DAILY_ROWS = 5_000;
const MAX_ENVIRONMENTS = 50;
/** The agents the scan returns before the cut to {@link MAX_AGENTS}: the handoffs need them all. */
const MAX_SCANNED_AGENTS = 10_000;
/** The traces a rollup read reads from the spans at most: a list in the query's text, twice. */
const MAX_SPAN_TRACES = 5_000;
/**
 * The size of the rollup read's text at most (`max_query_size`, 256 KiB by default): the list of
 * {@link MAX_SPAN_TRACES} trace ids twice, of up to 64 characters each, and the rest.
 */
const ROLLUP_QUERY_SIZE = 4 * 1024 * 1024;
const DAY_MS = 86_400_000;
const DAY_US = 86_400_000_000;

/** The activity rows from ClickHouse: two queries at once, the agents and the environments. */
export function clickHouseAgentActivity(
  client: ClickHouseClient,
  options: ClickHouseActivityOptions = {},
): AgentActivitySource {
  const { read = "auto" } = options;
  return async (projectId, window, merges) => {
    const params = queryParams(projectId, window, merges);
    const [agents, environments] = await Promise.all([
      read === "spans"
        ? readRows<AgentScanRow>(client, spanAgentsQuery(window), params)
        : rollupAgents(client, window, params, read === "rollup"),
      readRows<{ name: string }>(client, ENVIRONMENTS_QUERY, params),
    ]);
    return {
      agents: agents.slice(0, MAX_AGENTS).map(toStatsRow),
      handoffs: handoffsOf(agents),
      daily: dailyOf(agents),
      environments: environments.map((row) => row.name),
    };
  };
}

/** The agent rows from the rollup when it covers the window, else from the spans. `required`: throw in place of the span read. */
async function rollupAgents(
  client: ClickHouseClient,
  window: AgentWindow,
  params: Record<string, unknown>,
  required: boolean,
): Promise<AgentScanRow[]> {
  const spanTraces = await rollupPlan(client, window, params);
  if (spanTraces) {
    try {
      return await readRows<AgentScanRow>(client, rollupAgentsQuery(window, spanTraces), params, {
        max_query_size: ROLLUP_QUERY_SIZE,
      });
    } catch (error) {
      // A list too long for the query (very long trace ids): the span read answers.
      if (required) throw error;
    }
  } else if (required) {
    throw new Error("the agent run rollup does not cover the window");
  }
  return readRows<AgentScanRow>(client, spanAgentsQuery(window), params);
}

// — Queries ————————————————————————————————————————————————————————————————————

/**
 * One row per agent after merges, busiest first: runs, failed runs, cost, p95 run latency, first
 * and last seen; its runs per window day (`days`: the days and their runs; a run's day is its first
 * span's); and its callers (`caller_traces`: the runs with a span of that caller, and
 * `caller_invocations`: the `invoke_agent` spans of that caller).
 *
 * `pieces` gives one row per piece of a run (the run in one UTC day, or all of it): the agent after
 * merges, the trace, the first and last span start, the last span end, failed (0 or 1), the cost,
 * the callers before merges (`raw_callers`), and the callers of its `invoke_agent` spans before
 * merges with their counts (`raw_invoke_callers`, `raw_invoke_counts`).
 */
function agentsQuery(pieces: string): string {
  const merged = (column: string) =>
    `transform(${column}, {mergeFrom:Array(String)}, {mergeTo:Array(String)}, ${column})`;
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
      sumMap(invoke_keys, invoke_values) AS caller_invocations
    FROM (
      SELECT agent, trace_id,
        max(failed) AS failed,
        sum(cost) AS cost,
        dateDiff('microsecond', min(first_at), max(ended_at)) / 1000 AS duration_ms,
        min(first_at) AS first_seen_at,
        max(last_at) AS last_seen_at,
        intDiv(dateDiff('microsecond', {since:DateTime64(6, 'UTC')}, min(first_at)), ${DAY_US}) AS day,
        groupUniqArrayArray(callers) AS callers,
        groupArrayArray(invoke_callers) AS invoke_keys,
        groupArrayArray(invoke_counts) AS invoke_values
      FROM (
        SELECT agent, trace_id, first_at, last_at, ended_at, failed, cost,
          arrayFilter(c -> c != agent, arrayMap(c -> ${merged("c")}, raw_callers)) AS callers,
          arrayMap(c -> ${merged("c")}, raw_invoke_callers) AS mapped_invoke_callers,
          arrayFilter(c -> c != agent, mapped_invoke_callers) AS invoke_callers,
          arrayFilter((n, c) -> c != agent, raw_invoke_counts, mapped_invoke_callers) AS invoke_counts
        FROM (${pieces})
      )
      GROUP BY agent, trace_id
    )
    GROUP BY agent
    ORDER BY calls DESC, key
    LIMIT ${MAX_SCANNED_AGENTS}`;
}

/** The span read: each run of the window's spans is one piece. */
function spanAgentsQuery(window: AgentWindow): string {
  return agentsQuery(spanPieces(agentSpans(window), FAILED_FROM_KEYS));
}

/**
 * The rollup read: the rollup's pieces inside the window, and the spans of the window for
 * `spanTraces` (across an edge, or marked). The list is in the query's text, not a parameter: a
 * parameter goes in the URL, and a long URL may be refused on the way to the server.
 */
function rollupAgentsQuery(window: AgentWindow, spanTraces: readonly string[]): string {
  const traces = stringArray(spanTraces);
  const built = `
    SELECT transform(run.agent, {mergeFrom:Array(String)}, {mergeTo:Array(String)}, run.agent) AS agent,
      trace_id, run.first_at AS first_at, run.last_at AS last_at, run.ended_at AS ended_at,
      run.failed AS failed, run.cost AS cost, run.callers AS raw_callers,
      run.invoke_callers AS raw_invoke_callers, run.invoke_counts AS raw_invoke_counts
    FROM (
      SELECT trace_id, runs FROM ${AGENT_RUN_ROLLUP_TABLE} FINAL
      WHERE ${rollupDays()} AND trace_id NOT IN ${traces}${environmentFilter(window)}
    )
    ARRAY JOIN runs AS run
    WHERE run.first_at >= {since:DateTime64(6, 'UTC')} AND run.last_at < {until:DateTime64(6, 'UTC')}`;
  const live = `${agentSpans(window)} AND trace_id IN ${traces}`;
  return agentsQuery(`${built} UNION ALL ${spanPieces(live, "is_error")}`);
}

/** The rollup rows of the project on the window's days. */
function rollupDays(): string {
  return `project_id = {projectId:String}
    AND day >= toDate({since:DateTime64(6, 'UTC')}) AND day <= toDate({until:DateTime64(6, 'UTC')})`;
}

/** The traces marked on the window's days: one more than the cap at most. */
const MARKED_TRACES_QUERY = `
  SELECT DISTINCT trace_id FROM (${markedTraceDays(rollupDays())})
  LIMIT ${MAX_SPAN_TRACES + 1}`;

/**
 * The traces with a built piece across an edge of the window: spans before and after it. Only the
 * days of the two edges can hold one.
 */
const EDGE_TRACES_QUERY = `
  SELECT DISTINCT trace_id FROM ${AGENT_RUN_ROLLUP_TABLE} FINAL
  WHERE project_id = {projectId:String}
    AND day IN (toDate({since:DateTime64(6, 'UTC')}), toDate({until:DateTime64(6, 'UTC')}))
    AND arrayExists(run ->
      (run.first_at < {since:DateTime64(6, 'UTC')} AND run.last_at >= {since:DateTime64(6, 'UTC')})
      OR (run.first_at < {until:DateTime64(6, 'UTC')} AND run.last_at >= {until:DateTime64(6, 'UTC')}),
      runs)
  LIMIT ${MAX_SPAN_TRACES + 1}`;

/**
 * The failure rule read from the attribute keys: what `spans.is_error` holds. The span read uses it,
 * so it reads what it read before the column, also on parts that do not have the column yet (it
 * would read the whole map there). The rollup read reads few spans and uses the column.
 */
const FAILED_FROM_KEYS = "status_code = 2 OR has(attributes.keys, 'error.type')";

/** The pieces of the spans that match `where`: one per agent after merges and trace; `failed` is the failure rule. */
function spanPieces(where: string, failed: string): string {
  return `
    SELECT agent, trace_id, first_at, last_at, ended_at, failed, cost, raw_callers,
      invokes.1 AS raw_invoke_callers, invokes.2 AS raw_invoke_counts
    FROM (
      SELECT ${mergedKey("agent_key")} AS agent, trace_id,
        min(started_at) AS first_at, max(started_at) AS last_at, max(ended_at) AS ended_at,
        max(${failed}) AS failed, sum(cost_usd) AS cost,
        groupUniqArrayIf(assumeNotNull(caller_agent_key), caller_agent_key IS NOT NULL) AS raw_callers,
        sumMapIf([assumeNotNull(caller_agent_key)], [toUInt64(1)],
          caller_agent_key IS NOT NULL AND operation_name = 'invoke_agent') AS invokes
      FROM spans FINAL
      WHERE ${where}
      GROUP BY agent, trace_id
    )`;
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
  return `project_id = {projectId:String} AND agent_key IS NOT NULL
    AND started_at >= {since:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}${environmentFilter(window)}`;
}

/** The traces of the window's environment, when it names one. */
function environmentFilter(window: AgentWindow): string {
  return window.environment
    ? ` AND trace_id IN (
        SELECT trace_id FROM traces FINAL
        WHERE project_id = {projectId:String} AND environment = {environment:String}
          AND started_at >= {environmentSince:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}
      )`
    : "";
}

// — Helpers ——————————————————————————————————————————————————————————————————

/**
 * The traces a rollup read of the window reads from the spans (marked, or with a piece across an
 * edge), or null when the rollup does not cover the window (no build of old days yet, or the window
 * starts before it) or more than {@link MAX_SPAN_TRACES} traces need their spans.
 */
async function rollupPlan(
  client: ClickHouseClient,
  window: AgentWindow,
  params: Record<string, unknown>,
): Promise<string[] | null> {
  const [row] = await readRows<{
    covered: string;
    covered_ms: string;
    marked: string[];
    edges: string[];
  }>(
    client,
    `SELECT
      (SELECT count() FROM ${AGENT_RUN_ROLLUP_COVERAGE_TABLE}) AS covered,
      (SELECT toUnixTimestamp64Milli(min(covered_since)) FROM ${AGENT_RUN_ROLLUP_COVERAGE_TABLE}) AS covered_ms,
      (SELECT groupArray(trace_id) FROM (${MARKED_TRACES_QUERY})) AS marked,
      (SELECT groupArray(trace_id) FROM (${EDGE_TRACES_QUERY})) AS edges`,
    params,
  );
  if (!row || Number(row.covered) === 0) return null;
  if (window.since.getTime() < Number(row.covered_ms)) return null;
  const spanTraces = [...new Set([...row.marked, ...row.edges])];
  return spanTraces.length > MAX_SPAN_TRACES ? null : spanTraces;
}

/** A ClickHouse `Array(String)` literal: each value quoted, with `\\` and `'` escaped. */
export function stringArray(values: readonly string[]): string {
  const quoted = values.map(
    (value) => `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`,
  );
  return `CAST([${quoted.join(", ")}] AS Array(String))`;
}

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
    ...mergeParams(merges),
  };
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

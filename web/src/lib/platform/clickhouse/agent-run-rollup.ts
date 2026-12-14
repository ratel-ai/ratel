import type { ClickHouseClient } from "@clickhouse/client";
import { JOURNAL_TABLE, quoteIdentifier } from "./migrate";

/**
 * The agent run rollup (ADR-0029, migration `0011_agent_run_rollup`): the runs of each trace and
 * UTC day, built from `spans FINAL`, so the agents activity reads one row per trace and day in place
 * of each span (`views/agents/adapters/clickhouse-activity.ts`).
 *
 * Two tables, both keyed by project, UTC day and trace:
 * - The marks (`agent_run_marks`): the materialized view `agent_run_rollup_marks` writes one for each
 *   trace-day of each write to `spans` (a new span, a new version, a delete row), with the time of
 *   the write as its version.
 * - The builds (`agent_run_rollup`): the trace's agent spans of that day, one tuple per agent, read
 *   from `spans FINAL`. Its version is the time of its read minus {@link BUILD_LAG_MS}. A trace-day
 *   with no agent span is built with no runs (not as a delete: `FINAL` keeps it, so its version
 *   still counts against its mark).
 *
 * A trace-day whose mark is newer than its build is marked ({@link markedTraceDays}): a read reads
 * its spans. So a build stands only for the marks written at least {@link BUILD_LAG_MS} before it
 * read, whose spans it saw. The rows are exact whatever the build step does; a late build only
 * makes reads read more spans. The marks are a table of their own, so a merge never drops a build
 * for a mark: a read that lists the marked traces first still finds the builds of the others. The
 * marks go to the queue (`agent_run_rollup_queue`, by the view `agent_run_rollup_queue_feed`), and the
 * build step ({@link buildQueuedAgentRuns}) builds them in the order they were written.
 *
 * Old days: the views see only new writes. The operator builds the days written before the migration
 * with {@link buildAgentRunDay} (`scripts/build-agent-run-rollup.mts`), newest first, and records
 * each with {@link recordAgentRunCoverage}. A read whose window starts before the coverage reads the
 * spans.
 *
 * Deletes that are not writes (`DELETE FROM`) do not reach the views: the retention marks the
 * trace-days it changed and prunes the rows reads no longer need ({@link afterSpanRetention}), and
 * the delete of a project deletes its rows ({@link deleteAgentRunRollup}). A deployment with no
 * span before the migration is covered at once ({@link coverWhenNoOldSpans}).
 */

export const AGENT_RUN_ROLLUP_TABLE = "agent_run_rollup";
export const AGENT_RUN_MARKS_TABLE = "agent_run_marks";
export const AGENT_RUN_ROLLUP_QUEUE_TABLE = "agent_run_rollup_queue";
export const AGENT_RUN_ROLLUP_COVERAGE_TABLE = "agent_run_rollup_coverage";
/** The migration that made the rollup: its time in the journal starts the views' marks. */
const ROLLUP_MIGRATION = "0011_agent_run_rollup";

/**
 * How long a write may take to be visible to a read of another statement (the source part of an
 * insert block, a replica's fetch): a build trusts only the marks at least this old.
 */
export const BUILD_LAG_MS = 120_000;

/** The queued marks one build statement takes at most. */
const BUILD_CHUNK = 20_000;
/** The time of one drain step. */
const BUILD_BUDGET_MS = 20_000;

/** Where the build step keeps its place in the queue: the time of the next mark, in microseconds. */
export interface RollupCursor {
  read(): Promise<number | null>;
  save(markedAtUs: number): Promise<void>;
}

/** What one run of the build step did. */
export type RollupBuild = { traceDays: number; statements: number };

/**
 * The build step: the queued marks at least `lagMs` old, oldest first, in chunks of at most
 * {@link BUILD_CHUNK}, while the budget lasts. Each chunk rebuilds its trace-days from `spans
 * FINAL`, then moves the cursor past them. A stop between the two builds the chunk again, which is
 * safe.
 */
export async function buildQueuedAgentRuns(
  client: ClickHouseClient,
  cursor: RollupCursor,
  options: { lagMs?: number; budgetMs?: number; chunk?: number; clock?: () => number } = {},
): Promise<RollupBuild> {
  const {
    lagMs = BUILD_LAG_MS,
    budgetMs = BUILD_BUDGET_MS,
    chunk = BUILD_CHUNK,
    clock = Date.now,
  } = options;
  const started = clock();
  const out: RollupBuild = { traceDays: 0, statements: 0 };
  let from = (await cursor.read()) ?? 0;
  while (clock() - started < budgetMs) {
    const upper = (await serverTimeUs(client)) - lagMs * 1000;
    if (from >= upper) break;
    const to = await chunkEnd(client, from, upper, chunk);
    out.traceDays += await buildQueueRange(client, from, to, lagMs);
    out.statements += 1;
    from = to;
    await cursor.save(from);
    if (to >= upper) break;
  }
  return out;
}

/**
 * Builds the trace-days of one UTC day (`YYYY-MM-DD`) that have an agent span: of one project, or
 * of all. The build of old days; it writes no delete, so a trace-day with a mark and no agent span
 * stays marked until the build step. Returns the trace-days written.
 */
export async function buildAgentRunDay(
  client: ClickHouseClient,
  day: string,
  options: { projectId?: string; lagMs?: number } = {},
): Promise<number> {
  const { projectId, lagMs = BUILD_LAG_MS } = options;
  const where = `toDate(started_at) = {day:Date}${projectId ? " AND project_id = {projectId:String}" : ""}`;
  const result = await client.command({
    query: `INSERT INTO ${AGENT_RUN_ROLLUP_TABLE}
        (project_id, day, trace_id, runs, min_received_at, version)
      SELECT project_id, day, trace_id, runs, min_received_at, ${buildVersion()}
      FROM (${builtRuns(where)})`,
    query_params: { day, projectId: projectId ?? "", lagUs: lagMs * 1000 },
    clickhouse_settings: BUILD_SETTINGS,
  });
  return writtenRows(result.summary);
}

/** What a build of old days did. */
export type OldDaysBuild = { days: number; traceDays: number; coveredSince: Date | null };

/**
 * The build of the days written before the migration (the operator step): each day that has spans,
 * from the newest to the oldest, and after each one the coverage from that day on. It goes on below
 * the coverage, so a stopped run resumes where it stopped. Past the oldest day it records the
 * coverage of all time (also when `spans` is empty). `onDay` hears of each day; `pauseMs` waits between days.
 */
export async function buildOldAgentRunDays(
  client: ClickHouseClient,
  options: {
    lagMs?: number;
    pauseMs?: number;
    onDay?: (day: string, traceDays: number) => void;
  } = {},
): Promise<OldDaysBuild> {
  const { lagMs, pauseMs = 0, onDay } = options;
  const out: OldDaysBuild = { days: 0, traceDays: 0, coveredSince: await agentRunCoverage(client) };
  // The days that have spans, newest first: a span with a wrong time (1970, a year ahead) adds one
  // day, not every day between.
  const result = await client.query({
    query: "SELECT DISTINCT toString(toDate(started_at)) AS day FROM spans ORDER BY day DESC",
    format: "JSONEachRow",
  });
  const below = out.coveredSince ? dayBefore(out.coveredSince) : null;
  for (const { day } of await result.json<{ day: string }>()) {
    if (below !== null && day > below) continue;
    const traceDays = await buildAgentRunDay(client, day, { lagMs });
    const since = new Date(`${day}T00:00:00.000Z`);
    await recordAgentRunCoverage(client, since);
    out.days += 1;
    out.traceDays += traceDays;
    out.coveredSince = since;
    onDay?.(day, traceDays);
    if (pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
  if (out.coveredSince?.getTime() !== 0) {
    out.coveredSince = new Date(0);
    await recordAgentRunCoverage(client, out.coveredSince);
  }
  return out;
}

/** Records that every trace-day from `since` on has a build or a later mark. */
export async function recordAgentRunCoverage(client: ClickHouseClient, since: Date): Promise<void> {
  await client.insert({
    table: AGENT_RUN_ROLLUP_COVERAGE_TABLE,
    values: [{ covered_since: since.toISOString().replace("T", " ").replace("Z", "") }],
    format: "JSONEachRow",
  });
}

/** The earliest time from which the rollup has every trace-day, or null before any build of old days. */
export async function agentRunCoverage(client: ClickHouseClient): Promise<Date | null> {
  const result = await client.query({
    query: `SELECT toUnixTimestamp64Milli(min(covered_since)) AS since, count() AS n
      FROM ${AGENT_RUN_ROLLUP_COVERAGE_TABLE}`,
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ since: string | number; n: string | number }>();
  return row && Number(row.n) > 0 ? new Date(Number(row.since)) : null;
}

/**
 * After the retention of `spans` (rows received before `cutoff`, outside `held`): marks each built
 * trace-day that held such an agent span, so reads read its spans until the build step builds it
 * again.
 */
export async function markAgentRunsReceivedBefore(
  client: ClickHouseClient,
  cutoff: string,
  held: readonly string[],
): Promise<void> {
  await client.command({
    query: `INSERT INTO ${AGENT_RUN_MARKS_TABLE} (project_id, day, trace_id, version)
      SELECT project_id, day, trace_id, toUInt64(toUnixTimestamp64Micro(nowInBlock64(6)))
      FROM ${AGENT_RUN_ROLLUP_TABLE} FINAL
      WHERE min_received_at < {cutoff:DateTime64(6, 'UTC')} AND project_id NOT IN {held:Array(String)}`,
    query_params: { cutoff, held: [...held] },
    clickhouse_settings: BUILD_SETTINGS,
  });
}

/**
 * The marked trace-days among the rows that match `where` (columns of both tables: `project_id`,
 * `day`, `trace_id`): those whose newest mark is newer than their newest build, or that have no
 * build (its version reads as 0). A mark and a build of the same version count as a mark. Both
 * tables are sorted by the join's key, so the join merges them in order.
 */
export function markedTraceDays(where: string): string {
  return `
    SELECT m.day AS day, m.trace_id AS trace_id
    FROM (SELECT day, trace_id, version FROM ${AGENT_RUN_MARKS_TABLE} FINAL WHERE ${where}) AS m
    LEFT JOIN (SELECT day, trace_id, version FROM ${AGENT_RUN_ROLLUP_TABLE} FINAL WHERE ${where}) AS b
      ON m.day = b.day AND m.trace_id = b.trace_id
    WHERE m.version >= b.version
    SETTINGS join_algorithm = 'full_sorting_merge', join_use_nulls = 0`;
}

/**
 * The retention's upkeep of the rollup, after the retention of `spans`: marks the trace-days that
 * lost an agent span ({@link markAgentRunsReceivedBefore}), then prunes ({@link pruneAgentRunRollup}).
 */
export async function afterSpanRetention(
  client: ClickHouseClient,
  cutoff: string,
  held: readonly string[],
  onCluster = "",
): Promise<void> {
  await markAgentRunsReceivedBefore(client, cutoff, held);
  await pruneAgentRunRollup(client, onCluster);
}

/**
 * Deletes the rows a read no longer needs, on days before yesterday: each mark older than its
 * trace-day's build (the build stands for it), then each build with no runs whose trace-day has no
 * mark left (a read finds no runs either way). A read sees the same trace-days before and after. A
 * mark is deleted by its version, so a newer mark written meanwhile stays; a build by its key, so
 * no older build of that trace-day comes back.
 */
export async function pruneAgentRunRollup(client: ClickHouseClient, onCluster = ""): Promise<void> {
  const old = "day < yesterday()";
  await client.command({
    query: `DELETE FROM ${AGENT_RUN_MARKS_TABLE}${onCluster}
      WHERE (project_id, day, trace_id, version) IN (
        SELECT m.project_id, m.day, m.trace_id, m.version
        FROM (SELECT project_id, day, trace_id, version FROM ${AGENT_RUN_MARKS_TABLE} FINAL WHERE ${old}) AS m
        INNER JOIN (SELECT project_id, day, trace_id, version FROM ${AGENT_RUN_ROLLUP_TABLE} FINAL WHERE ${old}) AS b
          ON m.project_id = b.project_id AND m.day = b.day AND m.trace_id = b.trace_id
        WHERE m.version < b.version
        SETTINGS join_algorithm = 'full_sorting_merge')`,
    clickhouse_settings: BUILD_SETTINGS,
  });
  await client.command({
    query: `DELETE FROM ${AGENT_RUN_ROLLUP_TABLE}${onCluster}
      WHERE (project_id, day, trace_id) IN (
        SELECT project_id, day, trace_id FROM ${AGENT_RUN_ROLLUP_TABLE} FINAL
        WHERE ${old} AND empty(runs) AND (project_id, day, trace_id) NOT IN (
          SELECT project_id, day, trace_id FROM ${AGENT_RUN_MARKS_TABLE} FINAL WHERE ${old}))`,
    clickhouse_settings: BUILD_SETTINGS,
  });
}

/**
 * A deployment that had no span before the rollup's migration needs no build of old days: records
 * the coverage of all time. A span's version is the time of its Postgres read, so an hour of margin
 * covers the clocks. Returns whether it recorded it.
 */
export async function coverWhenNoOldSpans(client: ClickHouseClient): Promise<boolean> {
  if (await agentRunCoverage(client)) return false;
  const [applied] = await rowsOf<{ at: string | number | null }>(
    client,
    `SELECT toUnixTimestamp64Micro(min(applied_at)) AS at FROM ${quoteIdentifier(JOURNAL_TABLE)}
      WHERE name = {name:String} HAVING count() > 0`,
    { name: ROLLUP_MIGRATION },
  );
  if (!applied?.at) return false;
  const older = await rowsOf<{ one: number }>(
    client,
    "SELECT 1 AS one FROM spans WHERE version < {before:UInt64} LIMIT 1",
    { before: Number(applied.at) + 3_600_000_000 },
  );
  if (older.length > 0) return false;
  await recordAgentRunCoverage(client, new Date(0));
  return true;
}

/** Deletes the builds, the marks and the queued marks of a deleted project. */
export async function deleteAgentRunRollup(
  client: ClickHouseClient,
  projectId: string,
  onCluster = "",
): Promise<void> {
  for (const table of [
    AGENT_RUN_ROLLUP_TABLE,
    AGENT_RUN_MARKS_TABLE,
    AGENT_RUN_ROLLUP_QUEUE_TABLE,
  ]) {
    await client.command({
      query: `DELETE FROM ${table}${onCluster} WHERE project_id = {projectId:String}`,
      query_params: { projectId },
    });
  }
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** `FINAL` merged per partition: the partition (month of the day) is a function of the key. */
const BUILD_SETTINGS = { do_not_merge_across_partitions_select_final: 1 } as const;

/** The version of a build: the time of its read minus the lag (`{lagUs}`), in microseconds. */
function buildVersion(): string {
  return "toUInt64(toUnixTimestamp64Micro(now64(6))) - {lagUs:UInt64}";
}

/**
 * The runs of the agent spans that match `where`, one row per project, day and trace: a tuple per
 * agent, by agent. The rules are those of the agents activity: a run fails on a
 * span with `is_error`; a caller is a span's `caller_agent_key`; an invocation is an `invoke_agent`
 * span with a caller.
 */
function builtRuns(where: string): string {
  return `
    SELECT project_id, day, trace_id,
      arraySort(run -> run.1, groupArray((agent, first_at, last_at, ended_at, failed, cost, callers,
        invokes.1, invokes.2))) AS runs,
      min(min_received_at) AS min_received_at
    FROM (
      SELECT project_id, toDate(started_at) AS day, trace_id, assumeNotNull(agent_key) AS agent,
        min(started_at) AS first_at, max(started_at) AS last_at, max(ended_at) AS ended_at,
        max(is_error) AS failed, sum(cost_usd) AS cost,
        arraySort(groupUniqArrayIf(assumeNotNull(caller_agent_key), caller_agent_key IS NOT NULL)) AS callers,
        sumMapIf([assumeNotNull(caller_agent_key)], [toUInt64(1)],
          caller_agent_key IS NOT NULL AND operation_name = 'invoke_agent') AS invokes,
        min(received_at) AS min_received_at
      FROM spans FINAL
      WHERE agent_key IS NOT NULL AND ${where}
      GROUP BY project_id, day, trace_id, agent
    )
    GROUP BY project_id, day, trace_id`;
}

/**
 * Builds the trace-days of the marks queued in `[fromUs, toUs)`: a trace-day with agent spans gets
 * its runs, one with none no runs. Returns the trace-days written.
 */
async function buildQueueRange(
  client: ClickHouseClient,
  fromUs: number,
  toUs: number,
  lagMs: number,
): Promise<number> {
  const queued = `SELECT DISTINCT project_id, day, trace_id FROM ${AGENT_RUN_ROLLUP_QUEUE_TABLE}
    WHERE marked_at >= fromUnixTimestamp64Micro({fromUs:Int64}, 'UTC')
      AND marked_at < fromUnixTimestamp64Micro({toUs:Int64}, 'UTC')`;
  const result = await client.command({
    query: `INSERT INTO ${AGENT_RUN_ROLLUP_TABLE}
        (project_id, day, trace_id, runs, min_received_at, version)
      SELECT q.project_id, q.day, q.trace_id, b.runs, b.min_received_at, ${buildVersion()}
      FROM (${queued}) AS q
      LEFT JOIN (
        ${builtRuns(`(project_id, toDate(started_at), trace_id) IN (${queued})`)}
      ) AS b ON b.project_id = q.project_id AND b.day = q.day AND b.trace_id = q.trace_id`,
    query_params: { fromUs, toUs, lagUs: lagMs * 1000 },
    clickhouse_settings: { ...BUILD_SETTINGS, join_use_nulls: 0 },
  });
  return writtenRows(result.summary);
}

/**
 * The end of the next chunk: the time of the `chunk`-th mark after `fromUs`, or `upperUs` when
 * fewer are queued. Marks of one time are never split (they are one insert block).
 */
async function chunkEnd(
  client: ClickHouseClient,
  fromUs: number,
  upperUs: number,
  chunk: number,
): Promise<number> {
  const result = await client.query({
    query: `SELECT toUnixTimestamp64Micro(marked_at) AS at FROM ${AGENT_RUN_ROLLUP_QUEUE_TABLE}
      WHERE marked_at >= fromUnixTimestamp64Micro({fromUs:Int64}, 'UTC')
        AND marked_at < fromUnixTimestamp64Micro({upperUs:Int64}, 'UTC')
      ORDER BY marked_at
      LIMIT 1 OFFSET {chunk:UInt64}`,
    query_params: { fromUs, upperUs, chunk },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ at: string | number }>();
  if (!row) return upperUs;
  const at = Number(row.at);
  return at > fromUs ? at : fromUs + 1;
}

/** The server's time in microseconds: the clock of the marks, not the app's. */
async function serverTimeUs(client: ClickHouseClient): Promise<number> {
  const result = await client.query({
    query: "SELECT toUnixTimestamp64Micro(now64(6)) AS now",
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ now: string | number }>();
  return Number(row?.now);
}

async function rowsOf<T>(
  client: ClickHouseClient,
  query: string,
  params: Record<string, unknown>,
): Promise<T[]> {
  const result = await client.query({ query, query_params: params, format: "JSONEachRow" });
  return result.json<T>();
}

/** The UTC day (`YYYY-MM-DD`) before the one `at` falls on. */
function dayBefore(at: Date): string {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() - 1))
    .toISOString()
    .slice(0, 10);
}

function writtenRows(summary: { written_rows?: string } | undefined): number {
  return Number(summary?.written_rows ?? 0);
}

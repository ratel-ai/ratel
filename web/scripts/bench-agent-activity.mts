#!/usr/bin/env tsx
/**
 * Benchmark of the agents activity read on ClickHouse (ADR-0029), on synthetic data only: the read
 * before the rollup (a scan of `spans` with the `error.type` rule on the attribute keys), the span
 * read with `spans.is_error`, and the rollup read. Each one cold (the server's caches dropped, and
 * the OS page cache when `--cold-cmd` drops it) and warm (the median of five runs).
 *
 *   BENCH_CLICKHOUSE_URL=http://user:pass@localhost:8123 \
 *     pnpm --filter @ratel/platform exec tsx scripts/bench-agent-activity.mts \
 *     [--agent-spans 2500000] [--other-spans 3000000] [--marked 30] [--marks new|old] [--keep]
 *     [--cold-cmd "<shell command>"]
 *
 * It makes the database `ratel_bench_agents` on that server (dropped at the end without `--keep`),
 * migrates it, and writes one large project: traces of 28 spans over 7 days (two agent runs of 12
 * spans, the second called by the first, and 4 spans with no agent; 40 agents; 28 attribute keys a
 * span), 10% of the spans written again with another cost, and the spans of 20 other projects. Then
 * it builds the rollup of the old days and writes the spans of 30 more traces (marked, not built:
 * about the traces such a project writes in the 3 minutes before a build; `--marks new`, new traces
 * in the window's last hour, by default; `--marks old`, old traces written again). It reads a 7-day
 * window whose edges fall inside hours and inside runs. It prints JSON lines.
 */
import { execSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import type { ClickHouseClient } from "@clickhouse/client";
import { buildOldAgentRunDays } from "../src/lib/platform/clickhouse/agent-run-rollup";
import { openClickHouse } from "../src/lib/platform/clickhouse/client";
import { runClickHouseMigrations } from "../src/lib/platform/clickhouse/migrate";
import { clickHouseAgentActivity } from "../src/lib/views/agents/adapters/clickhouse-activity";
import {
  chTime,
  mergeParams,
  readRows,
} from "../src/lib/views/project-entities/clickhouse-read";

const DATABASE = "ratel_bench_agents";
const PROJECT = "bench-large";
const SPANS_PER_TRACE = 28;
const START = "2026-12-06 00:00:00";
const DAY_MS = 86_400_000;
const WARM_RUNS = 5;
/** The window: 7 days whose edges fall inside hours, as a "last 7 days" read does. */
const WINDOW = {
  since: new Date(Date.parse(`${START}Z`) + 17 * 60_000 + 23_000),
  until: new Date(Date.parse(`${START}Z`) + 7 * DAY_MS - 13 * 60_000),
};

async function main() {
  const args = process.argv.slice(2);
  const url = process.env.BENCH_CLICKHOUSE_URL;
  if (!url) throw new Error("BENCH_CLICKHOUSE_URL is not set");
  const agentSpans = Number(option(args, "--agent-spans") ?? 2_500_000);
  const otherSpans = Number(option(args, "--other-spans") ?? 3_000_000);
  const coldCmd = option(args, "--cold-cmd");
  const marked = Number(option(args, "--marked") ?? 30);
  const marks = option(args, "--marks") === "old" ? "old" : "new";
  const settings = benchSettings(url);
  const admin = await openClickHouse(settings, { database: null });
  await admin.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
  await admin.close();
  await runClickHouseMigrations({ settings, log: () => undefined });
  const client = await openClickHouse(settings);
  try {
    const seeded = await timed(() => seed(client, agentSpans, otherSpans));
    log({ step: "seed", ms: seeded.ms, ...(await counts(client)) });
    const built = await timed(() => buildOldAgentRunDays(client, { lagMs: 0 }));
    log({ step: "build of old days", ms: built.ms, days: built.value.days, traceDays: built.value.traceDays });
    await markTraces(client, marked, marks);
    log({ step: "marks", traces: marked, kind: marks });

    const reads = {
      before: () => beforeRead(client),
      spans: () => clickHouseAgentActivity(client, { read: "spans" })(PROJECT, WINDOW, new Map()),
      rollup: () => clickHouseAgentActivity(client, { read: "rollup" })(PROJECT, WINDOW, new Map()),
    };
    const results: Record<string, unknown> = {};
    for (const [name, read] of Object.entries(reads)) {
      results[name] = await measure(client, read, coldCmd);
      log({ read: name, phase: "is_error not materialized", ...(results[name] as object) });
    }
    const materialized = await timed(() => materializeIsError(client));
    log({ step: "MATERIALIZE COLUMN is_error", ms: materialized.ms });
    for (const name of ["spans", "rollup"] as const) {
      log({ read: name, phase: "is_error materialized", ...(await measure(client, reads[name], coldCmd)) });
    }
    const [before, spans, rollup] = [await reads.before(), await reads.spans(), await reads.rollup()];
    log({
      check: "same rows",
      spansEqualsBefore: isDeepStrictEqual(spans.agents, before),
      rollupEqualsSpans: isDeepStrictEqual(rollup, spans),
      agents: spans.agents.length,
    });
    log({ sizes: await sizes(client) });
  } finally {
    if (!args.includes("--keep")) await client.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
    await client.close();
  }
}

// — Data ———————————————————————————————————————————————————————————————————————

async function seed(client: ClickHouseClient, agentSpans: number, otherSpans: number) {
  const traces = Math.ceil(agentSpans / 24);
  const large = traces * SPANS_PER_TRACE;
  const total = large + otherSpans;
  const step = Math.floor((7 * DAY_MS * 1000) / traces);
  const agent = (offset: number) => `concat('agent-', toString((intDiv(n, 28) * 7 + ${offset}) % 40))`;
  await client.command({
    query: `INSERT INTO spans (project_id, trace_id, span_id, id, name, kind, span_class, started_at,
        ended_at, duration_ms, status_code, operation_name, cost_usd, attributes, attributes_json,
        attrs_truncated, agent_key, caller_agent_key, received_at, version, is_deleted)
      SELECT
        if(n < ${large}, '${PROJECT}', concat('bench-other-', toString(n % 20))) AS project_id,
        lower(hex(cityHash64(intDiv(n, 28), project_id))) AS trace_id,
        lower(hex(cityHash64(n))) AS span_id,
        toString(generateUUIDv4()) AS id, 'span', 1, 'other',
        toDateTime64('${START}', 6, 'UTC')
          + toIntervalMicrosecond(intDiv(n, 28) % ${traces} * ${step} + (n % 28) * 1000000) AS started_at,
        started_at + toIntervalMicrosecond(50000 + cityHash64(n, 1) % 4000000) AS ended_at,
        0,
        if(cityHash64(n, 2) % 200 = 0, 2, 1),
        if(n % 28 IN (0, 12), 'invoke_agent', 'chat'),
        if(n % 2 = 0, toDecimal64(cityHash64(n, 3) % 1000 / 1000000, 6), NULL),
        mapFromArrays(
          arrayConcat(arrayMap(i -> concat('attr.key.', toString(i)), range(28)),
            if(cityHash64(n, 4) % 300 = 0, ['error.type'], [])),
          arrayConcat(arrayMap(i -> concat('value-', toString(cityHash64(n, i) % 1000), '-abcdefghij'), range(28)),
            if(cityHash64(n, 4) % 300 = 0, ['timeout'], []))),
        '{}', false,
        multiIf(n % 28 < 12, ${agent(0)}, n % 28 < 24, ${agent(1)}, NULL),
        multiIf(n % 28 < 12, NULL, n % 28 < 24, ${agent(0)}, NULL),
        started_at, 1000, 0
      FROM (SELECT number AS n FROM numbers(${total}))`,
    clickhouse_settings: { max_insert_threads: 4 },
  });
  await client.command({
    query: `INSERT INTO spans SELECT * REPLACE (version + 1 AS version, cost_usd * 2 AS cost_usd)
      FROM spans WHERE cityHash64(span_id) % 10 = 0`,
  });
  await client.command({
    query: `INSERT INTO traces (project_id, trace_id, started_at, duration_ms, has_error,
        input_tokens, output_tokens, cost_usd, models, tools, agents, mcp_servers, environment,
        properties, updated_at, version)
      SELECT project_id, trace_id, min(started_at), 0, false, 0, 0, 0, [], [],
        groupUniqArrayIf(assumeNotNull(agent_key), agent_key IS NOT NULL), [],
        if(cityHash64(trace_id) % 3 = 0, 'staging', 'prod'), map(), now64(6), 1
      FROM spans GROUP BY project_id, trace_id`,
  });
}

/**
 * The writes since the last build, as marks: `new`, the spans of `count` new traces in the window's
 * last hour (ingest); `old`, the spans of `count` old traces written again (a reprice, a backfill).
 */
async function markTraces(client: ClickHouseClient, count: number, kind: "new" | "old") {
  const traces =
    kind === "new"
      ? `SELECT DISTINCT trace_id FROM spans WHERE project_id = '${PROJECT}'
          AND started_at >= {lastHour:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}
          ORDER BY trace_id LIMIT ${count}`
      : `SELECT DISTINCT trace_id FROM spans WHERE project_id = '${PROJECT}' ORDER BY trace_id LIMIT ${count}`;
  const rename = kind === "new" ? "concat('new-', trace_id) AS trace_id, concat('new-', span_id) AS span_id, " : "";
  await client.command({
    query: `INSERT INTO spans SELECT * REPLACE (${rename}version + 10 AS version) FROM spans FINAL
      WHERE project_id = '${PROJECT}' AND trace_id IN (${traces})`,
    query_params: {
      lastHour: chTime(new Date(WINDOW.until.getTime() - 3_600_000)),
      until: chTime(WINDOW.until),
    },
  });
}

async function materializeIsError(client: ClickHouseClient) {
  await client.command({
    query: "ALTER TABLE spans MATERIALIZE COLUMN is_error",
    clickhouse_settings: { mutations_sync: "1" },
  });
}

// — Reads ——————————————————————————————————————————————————————————————————————

/**
 * The read before ADR-0029, as it was: one scan of `spans FINAL` with the `error.type` rule on the
 * attribute keys. Its rows, in the shape of the new reads' agents.
 */
async function beforeRead(client: ClickHouseClient) {
  const params = {
    projectId: PROJECT,
    since: chTime(WINDOW.since),
    until: chTime(WINDOW.until),
    ...mergeParams(new Map()),
  };
  const merged = (column: string) =>
    `transform(assumeNotNull(${column}), {mergeFrom:Array(String)}, {mergeTo:Array(String)}, assumeNotNull(${column}))`;
  const [agents] = await Promise.all([
    readRows<{ key: string; workflow: number; calls: string; errors: string; cost_usd: number; p95_ms: number; first_ms: string; last_ms: string }>(
      client,
      `SELECT agent AS key, max(has_workflow) AS workflow, count() AS calls, countIf(failed) AS errors, toFloat64(sum(cost)) AS cost_usd,
        quantileExactInclusive(0.95)(duration_ms) AS p95_ms,
        toUnixTimestamp64Milli(min(first_seen_at)) AS first_ms,
        toUnixTimestamp64Milli(max(last_seen_at)) AS last_ms,
        sumMap([day], [toUInt64(1)]) AS days,
        sumMap(callers, arrayWithConstant(length(callers), toUInt64(1))) AS caller_traces,
        sumMap(invokers, arrayWithConstant(length(invokers), toUInt64(1))) AS caller_invocations
      FROM (
        SELECT agent, trace_id, max(failed) AS failed, countIf(root_workflow) > 0 AS has_workflow,
          sum(cost_usd) AS cost,
          dateDiff('microsecond', min(started_at), max(ended_at)) / 1000 AS duration_ms,
          min(started_at) AS first_seen_at, max(started_at) AS last_seen_at,
          intDiv(dateDiff('microsecond', {since:DateTime64(6, 'UTC')}, min(started_at)), 86400000000) AS day,
          arrayDistinct(groupArrayIf(caller, handoff)) AS callers,
          groupArrayIf(caller, handoff AND operation_name = 'invoke_agent') AS invokers
        FROM (
          SELECT ${merged("agent_key")} AS agent, ${merged("caller_agent_key")} AS caller,
            caller_agent_key IS NOT NULL AND caller != agent AS handoff,
            trace_id, operation_name, cost_usd, started_at, ended_at,
            operation_name = 'invoke_workflow' AND parent_span_id IS NULL AS root_workflow,
            status_code = 2 OR has(attributes.keys, 'error.type') AS failed
          FROM spans FINAL
          WHERE project_id = {projectId:String} AND agent_key IS NOT NULL
            AND started_at >= {since:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}
        )
        GROUP BY agent, trace_id
      )
      GROUP BY agent ORDER BY calls DESC, key LIMIT 10000`,
      params,
    ),
    readRows(
      client,
      `SELECT DISTINCT assumeNotNull(t.environment) AS name FROM traces AS t FINAL
      WHERE t.project_id = {projectId:String}
        AND t.started_at >= {since:DateTime64(6, 'UTC')} AND t.started_at < {until:DateTime64(6, 'UTC')}
        AND t.environment IS NOT NULL AND notEmpty(t.agents) ORDER BY name LIMIT 50`,
      params,
    ),
  ]);
  return agents.slice(0, 200).map((row) => ({
    key: row.key,
    workflow: Boolean(Number(row.workflow)),
    calls: Number(row.calls),
    errors: Number(row.errors),
    cost_usd: row.cost_usd,
    p95_ms: row.p95_ms,
    first_seen_at: new Date(Number(row.first_ms)),
    last_seen_at: new Date(Number(row.last_ms)),
  }));
}

/** Cold: one run after the caches are dropped. Warm: the median of {@link WARM_RUNS} after one more run. */
async function measure(client: ClickHouseClient, read: () => Promise<unknown>, coldCmd?: string) {
  await dropCaches(client, coldCmd);
  const cold = (await timed(read)).ms;
  await read();
  const warm: number[] = [];
  for (let run = 0; run < WARM_RUNS; run += 1) warm.push((await timed(read)).ms);
  warm.sort((a, b) => a - b);
  return { coldMs: cold, warmMs: warm[Math.floor(WARM_RUNS / 2)], warmRunsMs: warm };
}

async function dropCaches(client: ClickHouseClient, coldCmd?: string) {
  for (const cache of ["MARK CACHE", "UNCOMPRESSED CACHE", "QUERY CONDITION CACHE", "QUERY CACHE"]) {
    await client.command({ query: `SYSTEM DROP ${cache}` }).catch(() => undefined);
  }
  if (coldCmd) execSync(coldCmd, { stdio: "ignore" });
}

// — Helpers ——————————————————————————————————————————————————————————————————

async function counts(client: ClickHouseClient) {
  const [row] = await readRows<Record<string, string>>(
    client,
    `SELECT countIf(project_id = '${PROJECT}' AND agent_key IS NOT NULL) AS large_agent_spans,
      countIf(project_id = '${PROJECT}') AS large_spans, count() AS all_spans FROM spans FINAL`,
    {},
  );
  return row;
}

async function sizes(client: ClickHouseClient) {
  return readRows(
    client,
    `SELECT table, sum(rows) AS rows, formatReadableSize(sum(data_compressed_bytes)) AS compressed
    FROM system.parts WHERE database = currentDatabase() AND active
      AND table IN ('spans', 'agent_run_rollup', 'agent_run_rollup_queue')
    GROUP BY table ORDER BY table`,
    {},
  );
}

function benchSettings(url: string) {
  const parsed = new URL(url);
  const user = decodeURIComponent(parsed.username) || undefined;
  const password = decodeURIComponent(parsed.password) || undefined;
  parsed.username = "";
  parsed.password = "";
  return {
    url: parsed.toString().replace(/\/$/, ""),
    user,
    password,
    database: DATABASE,
    cluster: undefined,
    requestTimeoutMs: 600_000,
    rqlUser: "ratel_rql",
    rqlPassword: undefined,
  };
}

async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = performance.now();
  const value = await work();
  return { value, ms: Math.round(performance.now() - started) };
}

function option(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function log(line: Record<string, unknown>) {
  console.log(JSON.stringify(line));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

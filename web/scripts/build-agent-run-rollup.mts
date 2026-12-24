#!/usr/bin/env tsx
/**
 * The operator steps of the agent run rollup (ADR-0029). The migration `0011_agent_run_rollup`
 * changes only metadata; these steps do the heavy work, and nothing runs them on deploy.
 *
 *   pnpm --filter @ratel/platform exec tsx scripts/build-agent-run-rollup.mts [step]
 *
 * Steps:
 *   (none)                 Show the state: the coverage, the marks, the span days, the mutations.
 *   --materialize          Start `ALTER TABLE spans MATERIALIZE COLUMN is_error`: a mutation that
 *                          writes the column into the parts stored before the migration. It returns
 *                          at once; the server runs it in the background (see `system.mutations`).
 *                          Until it ends, a read computes the column from the attribute keys.
 *   --apply [--pause-ms n] Build the days written before the migration, newest first, and record
 *                          the coverage after each day. Safe to stop and to run again: it resumes
 *                          below the coverage. The agents activity reads the rollup for a window that
 *                          starts at or after the coverage.
 *   --check --project <id> [--days n]
 *                          Read one project's activity of the last n days (7) from the spans and
 *                          from the rollup, print both times and whether the rows are the same. The
 *                          two reads run one after the other: a project that receives spans
 *                          meanwhile can differ by those spans.
 *
 * The settings come from src/config.ts (CLICKHOUSE_URL, CLICKHOUSE_USER, CLICKHOUSE_PASSWORD,
 * CLICKHOUSE_DATABASE, CLICKHOUSE_CLUSTER). It logs counts and times only.
 */
import { isDeepStrictEqual } from "node:util";
import type { ClickHouseClient } from "@clickhouse/client";
import { getConfig } from "../src/config";
import {
  agentRunCoverage,
  buildOldAgentRunDays,
  markedTraceDays,
} from "../src/lib/platform/clickhouse/agent-run-rollup";
import { openClickHouse } from "../src/lib/platform/clickhouse/client";
import { quoteIdentifier } from "../src/lib/platform/clickhouse/migrate";
import { clickHouseAgentActivity } from "../src/lib/views/agents/adapters/clickhouse-activity";

const DAY_MS = 86_400_000;
const BUILD_TIMEOUT_MS = 3_600_000;

async function main() {
  const args = process.argv.slice(2);
  const settings = getConfig().telemetry.clickhouse;
  // A day of a large deployment can take minutes to build: no 30 s request timeout here.
  const client = await openClickHouse({ ...settings, requestTimeoutMs: BUILD_TIMEOUT_MS });
  try {
    if (args.includes("--materialize")) return await materialize(client, settings.cluster);
    if (args.includes("--apply")) return await apply(client, Number(option(args, "--pause-ms") ?? 0));
    if (args.includes("--check")) {
      const projectId = option(args, "--project");
      if (!projectId) throw new Error("--check needs --project <id>");
      return await check(client, projectId, Number(option(args, "--days") ?? 7));
    }
    await status(client);
  } finally {
    await client.close();
  }
}

async function materialize(client: ClickHouseClient, cluster: string | undefined) {
  const onCluster = cluster ? ` ON CLUSTER ${quoteIdentifier(cluster)}` : "";
  await client.command({ query: `ALTER TABLE spans${onCluster} MATERIALIZE COLUMN is_error` });
  console.log("[rollup] MATERIALIZE COLUMN is_error started; follow it in system.mutations");
}

async function apply(client: ClickHouseClient, pauseMs: number) {
  const started = Date.now();
  const run = await buildOldAgentRunDays(client, {
    pauseMs,
    onDay: (day, traceDays) =>
      console.log(`[rollup] built ${day}: ${traceDays} trace-days (${seconds(started)} s)`),
  });
  console.log(
    `[rollup] done: ${run.days} days, ${run.traceDays} trace-days, covered since ${run.coveredSince?.toISOString()} (${seconds(started)} s)`,
  );
}

async function check(client: ClickHouseClient, projectId: string, days: number) {
  const until = new Date();
  const window = { since: new Date(until.getTime() - days * DAY_MS), until };
  const timed = async (read: "spans" | "rollup") => {
    const started = Date.now();
    const rows = await clickHouseAgentActivity(client, { read })(projectId, window, new Map());
    return { rows, ms: Date.now() - started };
  };
  const spans = await timed("spans");
  const rollup = await timed("rollup");
  console.log(
    JSON.stringify({
      projectId,
      days,
      spansMs: spans.ms,
      rollupMs: rollup.ms,
      agents: spans.rows.agents.length,
      same: isDeepStrictEqual(spans.rows, rollup.rows),
    }),
  );
}

async function status(client: ClickHouseClient) {
  const coverage = await agentRunCoverage(client);
  const rows = async (query: string) =>
    (await client.query({ query, format: "JSONEachRow" })).json<Record<string, unknown>>();
  console.log(JSON.stringify({ coveredSince: coverage?.toISOString() ?? null }));
  for (const row of [
    ...(await rows(`SELECT (SELECT count() FROM (${markedTraceDays("1")})) AS marked,
      (SELECT count() FROM agent_run_rollup FINAL) AS built`)),
    ...(await rows(`SELECT toString(toDate(min(started_at))) AS first_span_day,
      toString(toDate(max(started_at))) AS last_span_day FROM spans`)),
    ...(await rows(`SELECT command, parts_to_do, is_done, latest_fail_reason FROM system.mutations
      WHERE database = currentDatabase() AND table = 'spans' AND command ILIKE '%is_error%'`)),
  ]) {
    console.log(JSON.stringify(row));
  }
}

function option(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function seconds(since: number): string {
  return ((Date.now() - since) / 1000).toFixed(1);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

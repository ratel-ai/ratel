import assert from "node:assert/strict";
import { test } from "node:test";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { loadReadingCoverage } from "@/lib/views/health/coverage-load";

const NOW = new Date("2026-12-11T09:00:00Z");
const OTLP = { declared: 0, inferred: 0, otlp: 20 };

test("the window's runs: closed turns, and agent traces that made no turn", async () => {
  const { client, db } = await setupDb();
  // 30 traces made a turn; 70 older ones made none; web requests and old traces are no runs of the window.
  await client.query(
    `insert into trace_turns (project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at)
     select $1, 's' || k, 'otlp:t' || k, 'otlp', 'otlp', case when k <= 30 then 'closed' else 'open' end, at, at, at
     from (select k, $2::timestamptz - k * interval '1 minute' as at from generate_series(1, 35) k) t`,
    [PROJECT_ID, NOW.toISOString()],
  );
  const traces = (
    prefix: string,
    n: number,
    llmCalls: number | null,
    models: string,
    daysAgo: number,
  ) =>
    client.query(
      `insert into otel_trace_summaries (project_id, trace_id, started_at, duration_ms, has_error, input_tokens, output_tokens, cost_usd, llm_calls, models, spans_max_received_at)
       select $1, $2 || k, at, 1, false, 0, 0, 0, $3::int, $4::text[], at
       from (select k, $5::timestamptz - make_interval(days => $6::int) - k * interval '1 minute' as at from generate_series(1, $7::int) k) t`,
      [PROJECT_ID, prefix, llmCalls, models, NOW.toISOString(), daysAgo, n],
    );
  await traces("t", 30, 1, "{}", 0);
  await traces("before-flag", 60, 2, "{}", 3);
  await traces("old-row", 10, null, "{gpt}", 3);
  await traces("web-request", 500, 0, "{}", 1);
  await traces("outside", 40, 1, "{}", 40);

  const run = { readAt: NOW, windowDays: 30, turnsScanned: 20 };
  const otlp = await loadReadingCoverage(PROJECT_ID, { ...run, mix: OTLP }, NOW, db);
  assert.deepEqual(otlp, {
    readAt: NOW.toISOString(),
    windowDays: 30,
    runsRead: 20,
    runsInWindow: 100,
    low: true,
  });
  const sdk = { declared: 20, inferred: 0, otlp: 0 };
  const ledgerOnly = await loadReadingCoverage(PROJECT_ID, { ...run, mix: sdk }, NOW, db);
  assert.deepEqual([ledgerOnly.runsInWindow, ledgerOnly.low], [30, false]);
});

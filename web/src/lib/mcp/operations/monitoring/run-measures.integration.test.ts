import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { dashboardReadOperations } from "./dashboards";
import { insertTrace, type Monitoring, monitoring, NOW } from "./test-support";

/**
 * RP-1806: query_monitoring charts tool calls and steps per run, and breaks a measure down by the
 * run's finish reason, from the per-run columns of the trace rollup.
 */

const SINCE = new Date(NOW.getTime() - 86_400_000).toISOString();
const UNTIL = NOW.toISOString();

let m: Monitoring;

before(async () => {
  m = await monitoring((deps) => dashboardReadOperations(deps));
  const runs: [string, number, number, string, number | null][] = [
    ["a".repeat(32), 2, 3, "stop", 400],
    ["b".repeat(32), 6, 5, "length", 9_000],
    ["c".repeat(32), 1, 1, "stop", null],
  ];
  for (const [traceId, toolCalls, llmCalls, finishReason, ttftMs] of runs) {
    await insertTrace(m.client, traceId);
    await m.client.query(
      "update otel_trace_summaries set tool_calls = $1, llm_calls = $2, finish_reason = $3, ttft_ms = $4 where trace_id = $5",
      [toolCalls, llmCalls, finishReason, ttftMs, traceId],
    );
  }
});
after(() => m.client.close());

interface Metric {
  kind: "metric";
  /** MCP gives each group as its label, else its value. */
  series: { groups: string[]; total: number | null }[];
}

async function total(measure: string, aggregation: string): Promise<number | null> {
  const data = await m.data<{ result: Metric }>("query_monitoring", {
    query: { version: 1, kind: "metric", measures: [{ measure, aggregation }] },
    since: SINCE,
    until: UNTIL,
  });
  return data.result.series[0]?.total ?? null;
}

test("query_monitoring: tool_call_count over the runs", async () => {
  assert.equal(await total("tool_call_count", "sum"), 9);
  assert.equal(await total("tool_call_count", "avg"), 3);
  assert.equal(await total("tool_call_count", "p50"), 2);
});

test("query_monitoring: step_count over the runs", async () => {
  assert.equal(await total("step_count", "sum"), 9);
  assert.equal(await total("step_count", "p95"), 4.8);
});

// RP-1807: a provider stall shows in the p95 of the time to first token.
test("query_monitoring: ttft p50 and p95 over the runs that streamed", async () => {
  assert.equal(await total("ttft", "p50"), 4_700);
  assert.equal(await total("ttft", "p95"), 8_570);
});

test("query_monitoring: finish_reason is a breakdown", async () => {
  const data = await m.data<{ result: Metric }>("query_monitoring", {
    query: {
      version: 1,
      kind: "metric",
      measures: [{ measure: "trace_count", aggregation: "count" }],
      dimensions: ["finish_reason"],
    },
    since: SINCE,
    until: UNTIL,
  });
  assert.deepEqual(
    data.result.series.map((series) => [series.groups, series.total]),
    [
      [["stop"], 2],
      [["length"], 1],
    ],
  );
});

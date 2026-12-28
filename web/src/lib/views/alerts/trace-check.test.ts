import assert from "node:assert/strict";
import { test } from "node:test";
import { type Aggregation, type MeasureId, metricQuery } from "@/lib/contracts/query";
import { formOf, sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { alertFormQuery } from "./parse-rule";
import { alertTraceCheck, withoutCheck } from "./trace-check";
import type { AlertOperator } from "./types";

const SCORER = "22222222-2222-4222-8222-222222222222";

function checkOf(
  measure: MeasureId,
  aggregation: Aggregation,
  threshold: number,
  operator: AlertOperator = "above",
) {
  const filters = measure.startsWith("scorer_") ? { scorer: { id: SCORER } } : {};
  const query = alertFormQuery(formOf(metricQuery(measure, aggregation, { filters })));
  return alertTraceCheck({ query, operator, threshold });
}

test("each trace measure above keeps the traces over the threshold, in the Traces filter and in RQL", () => {
  assert.deepEqual(checkOf("error_rate", "rate", 0.05), {
    table: "traces",
    said: "Failed traces",
    clause: { status: "failed" },
    rql: "coalesce(root_error, has_error)",
  });
  assert.deepEqual(checkOf("latency", "p95", 2000), {
    table: "traces",
    said: "Traces of 2\u00a0s or longer",
    clause: { minDurationMs: 2000 },
    rql: "duration_ms >= 2000",
  });
  assert.deepEqual(checkOf("ttft", "p50", 800), {
    table: "traces",
    said: "Traces with a first token at 800\u00a0ms or later",
    clause: { minTtftMs: 800 },
    rql: "ttft_ms >= 800",
  });
  assert.deepEqual(checkOf("cost", "avg", 0.2), {
    table: "traces",
    said: "Traces that cost $0.20 or more",
    clause: { minCostUsd: 0.2 },
    rql: "cost_usd >= 0.2",
  });
  assert.deepEqual(checkOf("tokens", "avg", 5000), {
    table: "traces",
    said: "Traces of 5,000 tokens or more",
    clause: { minTokens: 5000 },
    rql: "input_tokens + output_tokens >= 5000",
  });
});

test("a count, a sum and a measure the filter cannot say keep every trace of the window", () => {
  const cases: [MeasureId, Aggregation][] = [
    ["trace_count", "count"],
    ["cost", "sum"],
    ["tokens", "sum"],
    ["tool_call_count", "avg"],
    ["step_count", "p95"],
    ["context_tokens", "sum"],
    ["context_cost", "sum"],
  ];
  for (const [measure, aggregation] of cases)
    assert.deepEqual(checkOf(measure, aggregation, 10), { table: "traces", said: "All traces" });
});

test("a rule below keeps every trace: no Traces filter keeps the traces under a value", () => {
  for (const [measure, aggregation] of [
    ["error_rate", "rate"],
    ["latency", "p95"],
    ["cost", "avg"],
  ] as const)
    assert.deepEqual(checkOf(measure, aggregation, 1, "below"), {
      table: "traces",
      said: "All traces",
    });
});

test("a scorer rule keeps the scorer's results that fail the check", () => {
  const scorer = `scorer_id = '${SCORER}'`;
  assert.deepEqual(checkOf("scorer_pass_rate", "rate", 0.9, "below"), {
    table: "scores",
    said: "Failed results of the scorer",
    scope: scorer,
    rql: "passed = false",
  });
  assert.deepEqual(checkOf("scorer_pass_rate", "rate", 0.5, "above"), {
    table: "scores",
    said: "Passed results of the scorer",
    scope: scorer,
    rql: "passed = true",
  });
  assert.deepEqual(checkOf("scorer_average", "avg", 0.7, "below"), {
    table: "scores",
    said: "Results of the scorer under 0.7",
    scope: scorer,
    rql: "passed is null and value < 0.7",
  });
  assert.deepEqual(checkOf("scorer_average", "avg", 3, "above"), {
    table: "scores",
    said: "Results of the scorer over 3",
    scope: scorer,
    rql: "passed is null and value > 3",
  });
  assert.deepEqual(checkOf("scorer_count", "count", 10), {
    table: "scores",
    said: "All results of the scorer",
    scope: scorer,
  });
});

test("without its check a scorer rule keeps all its results, and a trace rule every trace", () => {
  const scorerCheck = checkOf("scorer_pass_rate", "rate", 0.9, "below");
  assert.ok(scorerCheck);
  assert.deepEqual(withoutCheck(scorerCheck), {
    table: "scores",
    said: "All results of the scorer",
    scope: `scorer_id = '${SCORER}'`,
  });
  const latency = checkOf("latency", "p95", 2000);
  assert.ok(latency);
  assert.deepEqual(withoutCheck(latency), { table: "traces", said: "All traces" });
});

test("custom RQL text keeps every trace; a malformed query has no check", () => {
  assert.deepEqual(
    alertTraceCheck({ query: sqlWidgetQuery("select 1"), operator: "above", threshold: 1 }),
    { table: "traces", said: "All traces" },
  );
  assert.equal(alertTraceCheck({ query: null, operator: "above", threshold: 1 }), null);
});

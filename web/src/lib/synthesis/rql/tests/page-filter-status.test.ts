import assert from "node:assert/strict";
import { test } from "node:test";
import { metricQuery } from "@/lib/contracts/query";
import { pageFilterConditions } from "@/lib/synthesis/rql/domain/page-filter";
import { metricAsRql } from "@/lib/views/dashboards/metric-rql";

/**
 * FCI-72: a status filter on the RQL path reads the one failed-run rule (`run_failed`, FCI-40), as
 * the form's filter does, never "any span failed" (`has_error`).
 */

const param = (value: string | number) => `'${value}'`;

test("the page filter's Failed and OK read run_failed", () => {
  assert.deepEqual(pageFilterConditions({ status: "failed" }, param), [`"run_failed"`]);
  assert.deepEqual(pageFilterConditions({ status: "ok" }, param), [`not "run_failed"`]);
});

test("a metric's status filter is run_failed on traces and trace_run_failed on scores", () => {
  const traces = metricAsRql(
    metricQuery("trace_count", "count", { filters: { status: "failed" } }),
    "number",
    "day",
  );
  assert.match(traces, /where run_failed\b/);
  assert.doesNotMatch(traces, /has_error/);
  const scores = metricAsRql(
    metricQuery("scorer_count", "count", { filters: { status: "ok" } }),
    "number",
    "day",
  );
  assert.match(scores, /not trace_run_failed\b/);
});

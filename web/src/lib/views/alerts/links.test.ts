import assert from "node:assert/strict";
import { test } from "node:test";
import { metricQuery } from "@/lib/contracts/query";
import { traceFilterFromSearch } from "@/lib/synthesis/traces/v2/filters";
import { formOf, sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { type AlertTracesRule, alertTracesHref } from "./links";
import { alertFormQuery } from "./parse-rule";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const RULE: AlertTracesRule = {
  query: alertFormQuery(
    formOf(
      metricQuery("latency", "p95", { filters: { models: ["gpt-5"], environments: ["prod"] } }),
    ),
  ),
  operator: "above",
  threshold: 2000,
  windowMinutes: 15,
  at: new Date("2026-11-24T10:00:00Z"),
  kind: "fire",
};

/** The path, the range and the filter of a Traces address. */
function opened(href: string | null) {
  assert.ok(href);
  const url = new URL(href, "https://ratel.test");
  const range = ["range", "from", "to"].map((name) => url.searchParams.get(name));
  return { path: url.pathname, range, filter: traceFilterFromSearch(url.search) };
}

test("a rule of the form links to its traces: its filter, from a window before its window", () => {
  // A trace counts when it is known, after it ends: one that started a window earlier counts too.
  assert.deepEqual(opened(alertTracesHref(PROJECT, RULE)), {
    path: `/project/${PROJECT}/traces/turns`,
    range: ["exact", "2026-11-24T09:30:00.000Z", "2026-11-24T10:00:00.000Z"],
    filter: { models: ["gpt-5"], environments: ["prod"] },
  });
});

test("a fire of the error rate keeps the failed traces, with the rule's filter", () => {
  const query = alertFormQuery(
    formOf(metricQuery("error_rate", "rate", { filters: { models: ["gpt-5"] } })),
  );
  assert.deepEqual(opened(alertTracesHref(PROJECT, { ...RULE, query })).filter, {
    models: ["gpt-5"],
    status: "failed",
  });
});

test("a recovery and a rule below keep every trace of the window", () => {
  const query = alertFormQuery(formOf(metricQuery("error_rate", "rate")));
  for (const change of [{ kind: "recovery" as const }, { operator: "below" as const }]) {
    assert.deepEqual(opened(alertTracesHref(PROJECT, { ...RULE, query, ...change })).filter, {});
  }
});

test("an average cost or tokens above keeps the traces above the threshold", () => {
  const cost = alertFormQuery(formOf(metricQuery("cost", "avg")));
  assert.deepEqual(
    opened(alertTracesHref(PROJECT, { ...RULE, query: cost, threshold: 0.2 })).filter,
    { minCostUsd: 0.2 },
  );
  const tokens = alertFormQuery(formOf(metricQuery("tokens", "avg")));
  assert.deepEqual(
    opened(alertTracesHref(PROJECT, { ...RULE, query: tokens, threshold: 5000 })).filter,
    { minTokens: 5000 },
  );
  const sum = alertFormQuery(formOf(metricQuery("cost", "sum")));
  assert.deepEqual(opened(alertTracesHref(PROJECT, { ...RULE, query: sum })).filter, {});
});

test("custom RQL text and a malformed query have no traces link", () => {
  assert.equal(alertTracesHref(PROJECT, { ...RULE, query: sqlWidgetQuery("select 1") }), null);
  assert.equal(alertTracesHref(PROJECT, { ...RULE, query: null }), null);
});

test("the earlier start is an hour at most", () => {
  const day = opened(alertTracesHref(PROJECT, { ...RULE, windowMinutes: 1440 }));
  assert.deepEqual(day.range, ["exact", "2026-11-23T09:00:00.000Z", "2026-11-24T10:00:00.000Z"]);
});

test("a scorer rule has no traces link: the Traces filter cannot say its results", () => {
  const scorers = [
    ["scorer_pass_rate", "rate"],
    ["scorer_average", "avg"],
    ["scorer_count", "count"],
  ] as const;
  for (const [measure, aggregation] of scorers) {
    const query = alertFormQuery(formOf(metricQuery(measure, aggregation)));
    assert.equal(alertTracesHref(PROJECT, { ...RULE, query, operator: "below" }), null);
  }
});

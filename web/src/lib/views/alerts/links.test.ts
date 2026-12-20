import assert from "node:assert/strict";
import { test } from "node:test";
import { metricQuery } from "@/lib/contracts/query";
import { traceFilterFromSearch } from "@/lib/synthesis/traces/v2/filters";
import { formOf, sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { panelsOfAddress } from "@/lib/views/explore/state";
import { type AlertTracesRule, alertExploreHref, alertTracesHref } from "./links";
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

test("a rule of the form links to its traces: its filter and its check, from a window before its window", () => {
  // A trace counts when it is known, after it ends: one that started a window earlier counts too.
  assert.deepEqual(opened(alertTracesHref(PROJECT, RULE)), {
    path: `/project/${PROJECT}/traces/turns`,
    range: ["exact", "2026-11-24T09:30:00.000Z", "2026-11-24T10:00:00.000Z"],
    filter: { models: ["gpt-5"], environments: ["prod"], minDurationMs: 2000 },
  });
});

test("RTL-2424: the latency and the time to first token above keep the traces at or over the threshold", () => {
  const ttft = alertFormQuery(formOf(metricQuery("ttft", "p95")));
  assert.deepEqual(
    opened(alertTracesHref(PROJECT, { ...RULE, query: ttft, threshold: 800 })).filter,
    { minTtftMs: 800 },
  );
  // The page's matching traces have no message: the check holds as for a fire.
  const { kind: _, ...page } = RULE;
  assert.equal(opened(alertTracesHref(PROJECT, page)).filter.minDurationMs, 2000);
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

test("custom RQL text links to every trace of the window; a malformed query has no link", () => {
  assert.deepEqual(
    opened(alertTracesHref(PROJECT, { ...RULE, query: sqlWidgetQuery("select 1") })).filter,
    {},
  );
  assert.equal(alertTracesHref(PROJECT, { ...RULE, query: null }), null);
  assert.equal(alertExploreHref(PROJECT, { ...RULE, query: null }), null);
});

test("the earlier start is an hour at most", () => {
  const day = opened(alertTracesHref(PROJECT, { ...RULE, windowMinutes: 1440 }));
  assert.deepEqual(day.range, ["exact", "2026-11-23T09:00:00.000Z", "2026-11-24T10:00:00.000Z"]);
});

test("a scorer rule links to the scorer's failed results in Explore: the Traces filter has no scorer", () => {
  const scorer = "22222222-2222-4222-8222-222222222222";
  const query = alertFormQuery(
    formOf(
      metricQuery("scorer_pass_rate", "rate", {
        filters: { scorer: { id: scorer }, models: ["gpt-5"] },
      }),
    ),
  );
  const rule = { ...RULE, query, operator: "below" as const, threshold: 0.9 };
  const href = alertTracesHref(PROJECT, rule);
  assert.equal(href, alertExploreHref(PROJECT, rule));
  assert.deepEqual(explored(href), {
    path: `/project/${PROJECT}/explore`,
    range: ["exact", "2026-11-24T09:30:00.000Z", "2026-11-24T10:00:00.000Z"],
    chart: "table",
    title: "Failed results of the scorer",
    text: [
      "select trace_id, scorer, value, passed, scored_at",
      "from scores",
      `where scorer_id = '${scorer}' and passed = false`,
      "  and (contains(models, 'gpt-5'))",
      "order by scored_at desc",
      "limit 100",
    ].join("\n"),
  });
});

test("a recovery of a scorer rule keeps the scorer's results: only the check goes", () => {
  const scorer = "22222222-2222-4222-8222-222222222222";
  const query = alertFormQuery(
    formOf(metricQuery("scorer_pass_rate", "rate", { filters: { scorer: { id: scorer } } })),
  );
  const rule = { ...RULE, query, operator: "below" as const, kind: "recovery" as const };
  const { text } = explored(alertTracesHref(PROJECT, rule));
  assert.match(text, new RegExp(`\nwhere scorer_id = '${scorer}'\norder by`));
  assert.match(String(alertExploreHref(PROJECT, rule)), /panels=/);
  assert.equal(explored(alertExploreHref(PROJECT, rule)).title, "All results of the scorer");
});

test("Explore opens the same traces as a table of RQL rows, each one a trace", () => {
  assert.deepEqual(explored(alertExploreHref(PROJECT, RULE)), {
    path: `/project/${PROJECT}/explore`,
    range: ["exact", "2026-11-24T09:30:00.000Z", "2026-11-24T10:00:00.000Z"],
    chart: "table",
    title: "Traces of 2\u00a0s or longer",
    text: [
      "select trace_id, started_at, duration_ms, has_error, cost_usd, input_tokens + output_tokens as tokens",
      "from traces",
      "where duration_ms >= 2000",
      "  and (contains(models, 'gpt-5'))",
      "  and environment in ('prod')",
      "order by started_at desc",
      "limit 100",
    ].join("\n"),
  });
  const all = explored(alertExploreHref(PROJECT, { ...RULE, query: sqlWidgetQuery("select 1") }));
  assert.match(all.text, /^select trace_id.*\nfrom traces\norder by started_at desc\nlimit 100$/);
});

/** The path, the range and the one panel of an Explore address. */
function explored(href: string | null) {
  assert.ok(href);
  const url = new URL(href, "https://ratel.test");
  const parsed = panelsOfAddress(url.search, url.hash.slice(1) || null);
  assert.ok(parsed?.ok);
  const [panel] = parsed.panels;
  assert.equal(panel.query.kind, "sql");
  const range = ["range", "from", "to"].map((name) => url.searchParams.get(name));
  return {
    path: url.pathname,
    range,
    chart: panel.chart,
    title: panel.title,
    text: panel.query.text,
  };
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { type MetricQuery, metricQuery } from "@/lib/contracts/query";
import { alertFormQuery } from "@/lib/views/alerts/parse-rule";
import { formQuery } from "@/lib/views/dashboards/metric-rql";
import type { Dashboard, DashboardFilters } from "@/lib/views/dashboards/types";
import { formOf, sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { measureWidgetIds } from "@/lib/views/incidents/related";

const PROD = { environments: ["prod"] };

test("a widget on the rule's measure, no narrower than the rule, is related", () => {
  const rule = alert(metricQuery("error_rate", "rate", { filters: PROD }));
  const cases: [string, MetricQuery[], DashboardFilters, string[]][] = [
    ["same measure, no filter", [metricQuery("error_rate", "rate")], {}, ["w0"]],
    ["same filter", [metricQuery("error_rate", "rate", { filters: PROD })], {}, ["w0"]],
    ["grouped", [metricQuery("error_rate", "rate", { dimensions: ["model"] })], {}, ["w0"]],
    ["other aggregation", [metricQuery("error_rate", "rate")], {}, ["w0"]],
    ["other measure", [metricQuery("cost", "sum")], {}, []],
    [
      "narrower",
      [metricQuery("error_rate", "rate", { filters: { ...PROD, models: ["gpt"] } })],
      {},
      [],
    ],
    [
      "other value",
      [metricQuery("error_rate", "rate", { filters: { environments: ["dev"] } })],
      {},
      [],
    ],
    ["dashboard narrower", [metricQuery("error_rate", "rate")], { services: ["api"] }, []],
    ["dashboard same", [metricQuery("error_rate", "rate")], PROD, ["w0"]],
    ["two widgets", [metricQuery("cost", "sum"), metricQuery("error_rate", "rate")], {}, ["w1"]],
  ];
  for (const [name, queries, filters, expected] of cases)
    assert.deepEqual(measureWidgetIds(rule, dashboard(queries, filters)), expected, name);
});

test("a value list matches in any order", () => {
  const rule = alert(metricQuery("error_rate", "rate", { filters: { models: ["a", "b"] } }));
  const widget = metricQuery("error_rate", "rate", { filters: { models: ["b", "a"] } });
  assert.deepEqual(measureWidgetIds(rule, dashboard([widget], {})), ["w0"]);
});

test("a scorer measure matches the same scorer only", () => {
  const scorer = (id: string) =>
    metricQuery("scorer_average", "avg", { filters: { scorer: { id } } });
  const rule = alert(scorer("11111111-1111-4111-8111-111111111111"));
  assert.deepEqual(
    measureWidgetIds(rule, dashboard([scorer("11111111-1111-4111-8111-111111111111")], {})),
    ["w0"],
  );
  assert.deepEqual(
    measureWidgetIds(rule, dashboard([scorer("22222222-2222-4222-8222-222222222222")], {})),
    [],
  );
});

test("a rule of Custom text has no measure: only its pins are related", () => {
  const rule = sqlWidgetQuery("select count(*) from traces");
  assert.deepEqual(
    measureWidgetIds(rule, dashboard([metricQuery("trace_count", "count")], {})),
    [],
  );
});

function alert(query: MetricQuery) {
  return alertFormQuery(formOf(query));
}

function dashboard(queries: MetricQuery[], filters: DashboardFilters): Dashboard {
  return {
    id: "d",
    name: "D",
    filters,
    range: null,
    updatedAt: new Date(0),
    updatedByName: null,
    widgets: queries.map((query, i) => ({
      id: `w${i}`,
      title: "",
      chart: "line",
      query: formQuery(formOf(query), "line", "hour"),
      layout: { x: 0, y: 0, w: 6, h: 4 },
    })),
  };
}

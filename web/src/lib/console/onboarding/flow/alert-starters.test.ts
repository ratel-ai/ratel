import assert from "node:assert/strict";
import { test } from "node:test";
import { loadAlertBaseline } from "./alert-baseline";
import {
  ALERT_FORM_WINDOWS,
  alertMetrics,
  alertStarters,
  customAlertDraft,
  inputOfThreshold,
  thresholdOfInput,
} from "./alert-starters";
import type { ProjectBase } from "./project-base";

const byId = (now: Parameters<typeof alertStarters>[0]) =>
  Object.fromEntries(alertStarters(now).map((starter) => [starter.id, starter]));

test("each starter alerts at about twice what the project does now, with a floor", () => {
  const starters = byId({ errorRate: 0.042, dailyCost: 37, p95Ms: 4_300 });
  assert.equal(starters.errors.draft.threshold, 0.09);
  assert.equal(starters.cost.draft.threshold, 80);
  assert.equal(starters.latency.draft.threshold, 9_000);
  const quiet = byId({ errorRate: 0, dailyCost: 0.05, p95Ms: 120 });
  assert.equal(quiet.errors.draft.threshold, 0.05);
  assert.equal(quiet.cost.draft.threshold, 1);
  assert.equal(quiet.latency.draft.threshold, 1_000);
});

test("a measure with no base proposes nothing: no starter is made from no numbers", () => {
  assert.deepEqual(alertStarters({ errorRate: null, dailyCost: null, p95Ms: null }), []);
  const some = alertStarters({ errorRate: 0.01, dailyCost: null, p95Ms: 2_000 });
  assert.deepEqual(
    some.map((starter) => starter.id),
    ["errors", "latency"],
  );
});

test("a starter is a whole alert draft the alerts page's action takes", () => {
  const { errors, cost } = byId({ errorRate: 0.042, dailyCost: 37, p95Ms: 4_300 });
  assert.equal(errors.draft.operator, "above");
  assert.equal(errors.draft.windowMinutes, 60);
  assert.equal(errors.draft.query.kind, "sql");
  assert.equal(errors.draft.query.form?.measures[0].measure, "error_rate");
  assert.match(errors.draft.query.text, /from traces/);
  assert.equal(cost.draft.windowMinutes, 1440);
  assert.equal(errors.now, "4.2%");
  assert.equal(errors.detail, "Above 9% over 1 hour");
});

test("the form offers each measure, its starting line, and Now only where there is a base", () => {
  const metrics = alertMetrics({ errorRate: 0.042, dailyCost: null, p95Ms: null });
  assert.deepEqual(
    metrics.map((metric) => [metric.id, metric.label, metric.now]),
    [
      ["errors", "Error rate", "4.2%"],
      ["cost", "Cost", null],
      ["latency", "Latency", null],
    ],
  );
  const errors = metrics[0];
  assert.equal(errors.threshold, 0.05, "the form starts at 5%, whatever the base");
  assert.equal(errors.windowMinutes, 60);
  assert.deepEqual(ALERT_FORM_WINDOWS, [60, 1440]);
});

test("the form's threshold is typed in the unit a person reads: %, $ and seconds", () => {
  assert.equal(thresholdOfInput("errors", "5"), 0.05);
  assert.equal(thresholdOfInput("cost", "12.5"), 12.5);
  assert.equal(thresholdOfInput("latency", "30"), 30_000);
  assert.equal(inputOfThreshold("errors", 0.05), "5");
  assert.equal(inputOfThreshold("latency", 30_000), "30");
  assert.equal(thresholdOfInput("errors", ""), null);
  assert.equal(thresholdOfInput("errors", "-1"), null);
  assert.equal(thresholdOfInput("errors", "abc"), null);
});

test("the form makes the same draft a starter does, named after its measure", () => {
  const draft = customAlertDraft({ metric: "latency", threshold: 12_000, windowMinutes: 1440 });
  assert.match(draft.name, /^Latency above 12\ss$/);
  assert.equal(draft.operator, "above");
  assert.equal(draft.threshold, 12_000);
  assert.equal(draft.windowMinutes, 1440);
  assert.equal(draft.query.form?.measures[0].measure, "latency");
});

const BASE: ProjectBase = { traces: { traces: 240, days: 6 }, costed: { traces: 240, days: 6 } };

test("the loader reads a measure only on its base; cost is a day's share of the days with cost", async () => {
  const asked: string[] = [];
  const baseline = await loadAlertBaseline("p-1", {
    base: async () => BASE,
    measure: async (_projectId, query) => {
      const measure = query.form?.measures[0].measure ?? "?";
      asked.push(measure);
      const values: Record<string, number> = { error_rate: 0.042, cost: 70, latency: 4_300 };
      return values[measure] ?? null;
    },
  });
  assert.deepEqual(asked.sort(), ["cost", "error_rate", "latency"]);
  assert.deepEqual(baseline, { errorRate: 0.042, dailyCost: 70 / 6, p95Ms: 4_300 });
});

test("a project two days old gets its cost per day of those two days, not of the week", async () => {
  const baseline = await loadAlertBaseline("p-1", {
    base: async () => ({ ...BASE, costed: { traces: 120, days: 2 } }),
    measure: async (_projectId, query) => (query.form?.measures[0].measure === "cost" ? 20 : null),
  });
  assert.equal(baseline.dailyCost, 10);
});

test("with a few traces, or traces with no cost, those measures stay unread", async () => {
  const asked: string[] = [];
  const measure = async (
    _projectId: string,
    query: { form?: { measures: { measure: string }[] } },
  ) => {
    asked.push(query.form?.measures[0].measure ?? "?");
    return 1;
  };
  const thin = await loadAlertBaseline("p-1", {
    base: async () => ({ traces: { traces: 4, days: 1 }, costed: { traces: 2, days: 1 } }),
    measure,
  });
  assert.deepEqual(thin, { errorRate: null, dailyCost: null, p95Ms: null });
  assert.deepEqual(asked, []);
  const uncosted = await loadAlertBaseline("p-1", {
    base: async () => ({ ...BASE, costed: { traces: 0, days: 0 } }),
    measure,
  });
  assert.equal(uncosted.dailyCost, null);
  assert.equal(uncosted.errorRate, 1);
});

test("a read that fails leaves that measure without a number", async () => {
  const baseline = await loadAlertBaseline("p-1", {
    base: async () => BASE,
    measure: async () => {
      throw new Error("down");
    },
  });
  assert.deepEqual(baseline, { errorRate: null, dailyCost: null, p95Ms: null });
});

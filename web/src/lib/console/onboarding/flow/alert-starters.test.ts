import assert from "node:assert/strict";
import { test } from "node:test";
import { alertStarters, loadAlertStarters } from "./alert-starters";

const byId = (now: Parameters<typeof alertStarters>[0]) =>
  Object.fromEntries(alertStarters(now).map((starter) => [starter.id, starter]));

test("each starter alerts at about twice what the project does now, with a floor", () => {
  const starters = byId({ errorRate: 0.042, dailyCost: 37, p95Ms: 4_300 });
  assert.equal(starters.errors.draft.threshold, 0.09);
  assert.equal(starters.cost.draft.threshold, 80);
  assert.equal(starters.latency.draft.threshold, 9_000);
  // Quiet numbers still give a line worth hearing about.
  const quiet = byId({ errorRate: 0, dailyCost: 0.05, p95Ms: 120 });
  assert.equal(quiet.errors.draft.threshold, 0.05);
  assert.equal(quiet.cost.draft.threshold, 1);
  assert.equal(quiet.latency.draft.threshold, 1_000);
});

test("with no numbers yet, the starters take sensible defaults and say nothing about now", () => {
  const starters = byId({ errorRate: null, dailyCost: null, p95Ms: null });
  assert.equal(starters.errors.draft.threshold, 0.05);
  assert.equal(starters.cost.draft.threshold, 10);
  assert.equal(starters.latency.draft.threshold, 30_000);
  assert.equal(starters.errors.now, null);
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

test("the loader reads each measure over the last 7 days; cost is a day's share of the week", async () => {
  const asked: string[] = [];
  const starters = await loadAlertStarters("p-1", {
    measure: async (_projectId, query) => {
      const measure = query.form?.measures[0].measure ?? "?";
      asked.push(measure);
      return { error_rate: 0.042, cost: 70, latency: 4_300 }[measure] ?? null;
    },
  });
  assert.deepEqual(asked.sort(), ["cost", "error_rate", "latency"]);
  assert.equal(starters.find((s) => s.id === "cost")?.draft.threshold, 20);
});

test("a read that fails leaves that starter on its default", async () => {
  const starters = await loadAlertStarters("p-1", {
    measure: async () => {
      throw new Error("down");
    },
  });
  assert.equal(starters.find((s) => s.id === "latency")?.draft.threshold, 30_000);
});

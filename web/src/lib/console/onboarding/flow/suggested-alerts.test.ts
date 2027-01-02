import assert from "node:assert/strict";
import { test } from "node:test";
import { loadAlertBaseline } from "./alert-baseline";
import type { BaseSample } from "./project-base";
import { suggestedAlerts } from "./suggested-alerts";

const lines = (errors: number | null, latency: number | null) =>
  suggestedAlerts({ errors, latency }).map(({ draft }) => draft.threshold);

test("each alert speaks at about twice what the project does now, with a floor", () => {
  assert.deepEqual(lines(0.042, 4_300), [0.09, 9_000]);
  assert.deepEqual(lines(0, 120), [0.05, 1_000]);
  assert.deepEqual(lines(0.4, 74_000), [0.5, 200_000]);
});

test("a measure with no base starts at its usual line", () => {
  assert.deepEqual(lines(null, null), [0.05, 30_000]);
  assert.deepEqual(lines(0.042, null), [0.09, 30_000]);
});

test("each one is a whole alert draft that the action of the alerts page takes", () => {
  const [errors] = suggestedAlerts({ errors: 0.042, latency: null });
  assert.equal(errors?.draft.operator, "above");
  assert.equal(errors?.draft.windowMinutes, 60);
  assert.equal(errors?.draft.query.kind, "sql");
  assert.equal(errors?.draft.query.form?.measures[0].measure, "error_rate");
  assert.match(errors?.draft.query.text ?? "", /from traces/);
  assert.equal(errors?.detail, "Above 9% over 1 hour");
});

const BASE: BaseSample = { traces: 240, days: 6 };

test("the loader reads each measure of a project with a base", async () => {
  const baseline = await loadAlertBaseline("p-1", {
    base: async () => BASE,
    measure: async (_projectId, query) =>
      query.form?.measures[0].measure === "latency" ? 4_300 : 0.042,
  });
  assert.deepEqual(baseline, { errors: 0.042, latency: 4_300 });
});

test("with a few traces nothing is read", async () => {
  const thin = await loadAlertBaseline("p-1", {
    base: async () => ({ traces: 4, days: 1 }),
    measure: async () => assert.fail("no base, no read"),
  });
  assert.deepEqual(thin, { errors: null, latency: null });
});

test("a read that fails leaves that measure without a number", async () => {
  const baseline = await loadAlertBaseline("p-1", {
    base: async () => BASE,
    measure: async (_projectId, query) => {
      if (query.form?.measures[0].measure === "latency") throw new Error("down");
      return 0.01;
    },
  });
  assert.deepEqual(baseline, { errors: 0.01, latency: null });
});

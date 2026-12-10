import assert from "node:assert/strict";
import { test } from "node:test";
import { foldRunSteps, type StepSpan } from "@/lib/readings/trace-signals/run-steps/fold";
import { STEPS_NAMED, stepHighlights } from "@/lib/readings/trace-signals/run-steps/highlights";
import type { StoredRunStep, StoredRunSteps } from "@/lib/readings/trace-signals/run-steps/types";

const T0 = Date.parse("2026-09-01T00:00:00Z");

function span(traceId: string, spanId: string, over: Partial<StepSpan> = {}): StepSpan {
  return {
    traceId,
    spanId,
    parentSpanId: "root",
    sessionId: null,
    name: spanId,
    spanClass: "other",
    operationName: null,
    model: null,
    searchQuery: null,
    searchTarget: null,
    attributes: {},
    startedAt: new Date(T0),
    durationMs: 100,
    statusCode: 0,
    ...over,
  } as StepSpan;
}

const run = (traceId: string, inside: StepSpan[], over: Partial<StepSpan> = {}) => [
  span(traceId, "root", { parentSpanId: null, name: "order-sync", durationMs: 9_000, ...over }),
  ...inside,
];

const step = (label: string, over: Partial<StoredRunStep> = {}): StoredRunStep => ({
  key: `step:${label}`,
  kind: "step",
  label,
  calls: 10,
  failed: 0,
  retries: 0,
  medianMs: 100,
  medianOwnMs: 100,
  ...over,
});
const stored = (steps: StoredRunStep[]): StoredRunSteps => ({
  version: 1,
  runs: 10,
  spansRead: 100,
  steps,
  transitions: [],
  shapes: [],
});

test("the run's own span is left out of both lists: its failure and its time are the run's", () => {
  const found = stepHighlights(
    foldRunSteps([
      ...run("a", [span("a", "load"), span("a", "price", { durationMs: 700, statusCode: 2 })], {
        statusCode: 2,
      }),
      ...run("b", [span("b", "load"), span("b", "price", { durationMs: 700 })]),
    ]),
  );
  assert.equal(found.steps, 2);
  assert.deepEqual(
    found.failed.map((s) => [s.label, s.failed, s.calls]),
    [["price", 1, 2]],
  );
  assert.deepEqual(
    found.slow.map((s) => s.label),
    ["price", "load"],
  );
});

test("a step that is a run of its own elsewhere is still a step", () => {
  const found = stepHighlights(
    foldRunSteps([
      ...run("a", [span("a", "load")]),
      ...run("b", [span("b", "inner", { name: "load" })]),
      span("c", "root", { parentSpanId: null, name: "load" }),
    ]),
  );
  assert.equal(found.steps, 1);
});

test("one step alone is not the slow one, but its failures count", () => {
  const found = stepHighlights(stored([step("chat", { kind: "model", failed: 2 })]));
  assert.deepEqual(found.slow, []);
  assert.equal(found.failed.length, 1);
});

test("the slow list ranks by own time and leaves out the folded rare steps and instant ones", () => {
  const found = stepHighlights(
    stored([
      step("waits", { medianMs: 9_000, medianOwnMs: 50 }),
      step("works", { medianMs: 900, medianOwnMs: 900 }),
      step("instant", { medianMs: 0, medianOwnMs: 0 }),
      step("Other", { key: "other", kind: "other", medianOwnMs: 5_000, failed: 1 }),
    ]),
  );
  assert.deepEqual(
    found.slow.map((s) => s.label),
    ["works", "waits"],
  );
  assert.deepEqual(
    found.failed.map((s) => s.label),
    ["Other"],
    "a failure in a rare step is not hidden",
  );
});

test("most failed calls first, at most the steps a list names", () => {
  const many = Array.from({ length: STEPS_NAMED + 2 }, (_, i) => step(`s${i}`, { failed: i + 1 }));
  const found = stepHighlights(stored(many));
  assert.equal(found.failed.length, STEPS_NAMED);
  assert.equal(found.failed[0]?.label, `s${STEPS_NAMED + 1}`);
});

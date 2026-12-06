import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type RunFacts,
  runFailed,
  runStatusOf,
} from "@/lib/readings/trace-signals/signals/run-outcome";

const OK: RunFacts = {
  hasRoot: true,
  rootFailed: false,
  reported: null,
  lastModelCallFailed: false,
  lastModelCallCutOff: false,
};

test("a run whose root span failed is failed", () => {
  assert.equal(runStatusOf({ ...OK, rootFailed: true }), "failed");
});

test("a run whose last model call failed is failed, though its root span is ok", () => {
  assert.equal(runStatusOf({ ...OK, lastModelCallFailed: true }), "failed");
});

test("a failed child span alone does not fail the run: there is no such input", () => {
  // The rule reads the root and the last model call only. A tool call that failed and that the
  // agent recovered from leaves every input as OK, so the run is completed.
  assert.equal(runStatusOf(OK), "completed");
});

test("an aborted run (its last model call was cut off) is aborted, not failed", () => {
  assert.equal(runStatusOf({ ...OK, lastModelCallCutOff: true }), "aborted");
  assert.equal(runFailed({ ...OK, lastModelCallCutOff: true }), false);
});

test("the customer's reported outcome: failed fails the run, stopped stops it", () => {
  assert.equal(runStatusOf({ ...OK, reported: "failed" }), "failed");
  assert.equal(runStatusOf({ ...OK, reported: "stopped" }), "stopped");
  assert.equal(runStatusOf({ ...OK, reported: "stopped", lastModelCallCutOff: true }), "stopped");
});

test("a reported completion beats a cut-off, never an error", () => {
  assert.equal(
    runStatusOf({ ...OK, reported: "completed", lastModelCallCutOff: true }),
    "completed",
  );
  assert.equal(runStatusOf({ ...OK, reported: "completed", rootFailed: true }), "failed");
  assert.equal(runStatusOf({ ...OK, reported: "completed", lastModelCallFailed: true }), "failed");
});

test("a run without its top-level span is incomplete unless something already failed", () => {
  assert.equal(runStatusOf({ ...OK, hasRoot: false }), "incomplete");
  assert.equal(runStatusOf({ ...OK, hasRoot: false, lastModelCallFailed: true }), "failed");
});

test("runFailed is true exactly when the status is failed", () => {
  const cases: RunFacts[] = [
    OK,
    { ...OK, rootFailed: true },
    { ...OK, lastModelCallFailed: true },
    { ...OK, reported: "failed" },
    { ...OK, reported: "stopped" },
    { ...OK, lastModelCallCutOff: true },
    { ...OK, hasRoot: false },
  ];
  for (const facts of cases) {
    assert.equal(runFailed(facts), runStatusOf(facts) === "failed", JSON.stringify(facts));
  }
});

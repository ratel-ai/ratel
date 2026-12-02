import assert from "node:assert/strict";
import { test } from "node:test";
import { buildStages } from "./stages";

const states = (view: ReturnType<typeof buildStages>) =>
  view.stages.map((stage) => `${stage.label}:${stage.state}`);

test("the three stages of the build page follow the build's state", () => {
  assert.deepEqual(states(buildStages({ state: "queued", reason: null, started: false })), [
    "Setting up:active",
    "Building:todo",
    "Ready:todo",
  ]);
  assert.deepEqual(states(buildStages({ state: "building", reason: null, started: true })), [
    "Setting up:done",
    "Building:active",
    "Ready:todo",
  ]);
  assert.deepEqual(states(buildStages({ state: "ready", reason: null, started: true })), [
    "Setting up:done",
    "Building:done",
    "Ready:done",
  ]);
  const ready = buildStages({ state: "ready", reason: null, started: true });
  assert.equal(ready.waiting, null);
  assert.equal(ready.failure, null);
  assert.deepEqual(
    ready.stages.map((stage) => stage.key),
    ["setting_up", "building", "ready"],
  );
});

test("a build that waits for traces says how many are still needed, with every stage to do", () => {
  const view = buildStages({
    state: "waiting_for_traces",
    reason: null,
    started: false,
    tracesNeeded: 13,
  });
  assert.deepEqual(states(view), ["Setting up:todo", "Building:todo", "Ready:todo"]);
  assert.deepEqual(view.waiting, {
    tracesNeeded: 13,
    text: "The build starts when 20 traces of this agent arrived: 7 so far, 13 more needed.",
  });
  assert.equal(view.failure, null);
});

test("a failed build fails the stage it was in, with its reason", () => {
  const before = buildStages({ state: "failed", reason: "daily_budget", started: false });
  assert.deepEqual(states(before), ["Setting up:failed", "Building:todo", "Ready:todo"]);
  assert.deepEqual(before.failure, {
    reason: "daily_budget",
    text: "The organization's builder budget for today is used. Build again tomorrow.",
  });
  const during = buildStages({ state: "failed", reason: "builder_failed", started: true });
  assert.deepEqual(states(during), ["Setting up:done", "Building:failed", "Ready:todo"]);
  assert.equal(during.failure?.reason, "builder_failed");
  const unknown = buildStages({ state: "failed", reason: null, started: true });
  assert.equal(unknown.failure?.reason, "error");
});

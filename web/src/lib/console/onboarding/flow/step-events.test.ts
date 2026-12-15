import assert from "node:assert/strict";
import { test } from "node:test";
import { stepEventProperties, stepSeenKey } from "./step-events";

const NOW = new Date("2026-12-15T10:05:00Z");

test("a step shown carries its state and the project's age in seconds", () => {
  assert.deepEqual(
    stepEventProperties({
      step: "sample",
      state: "todo",
      projectCreatedAt: new Date("2026-12-15T10:03:30Z"),
      now: NOW,
    }),
    { step: "sample", state: "todo", project_age_s: 90 },
  );
});

test("an unknown step or state sends nothing", () => {
  const base = { projectCreatedAt: null, now: NOW };
  assert.equal(stepEventProperties({ ...base, step: "retired-step", state: "todo" }), null);
  assert.equal(stepEventProperties({ ...base, step: "traces", state: "next" }), null);
  assert.equal(stepEventProperties({ ...base, step: 3, state: null }), null);
});

test("without a creation time the age is not guessed; a clock behind it reads as zero", () => {
  assert.equal(
    stepEventProperties({ step: "traces", state: "done", projectCreatedAt: null, now: NOW })
      ?.project_age_s,
    null,
  );
  assert.equal(
    stepEventProperties({
      step: "traces",
      state: "done",
      projectCreatedAt: new Date("2026-12-15T10:06:00Z"),
      now: NOW,
    })?.project_age_s,
    0,
  );
});

test("each step and state of a project has its own key in the tab", () => {
  assert.notEqual(stepSeenKey("p-1", "traces", "todo"), stepSeenKey("p-1", "traces", "done"));
  assert.notEqual(stepSeenKey("p-1", "traces", "todo"), stepSeenKey("p-2", "traces", "todo"));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { stepEventProperties, stepSeenKey } from "./step-events";

const KNOWN = ["github", "traces"];
const NOW = new Date("2026-12-15T10:05:00Z");

test("a card shown carries its state, its place and the project's age in seconds", () => {
  assert.deepEqual(
    stepEventProperties({
      step: "github",
      state: "todo",
      known: KNOWN,
      place: 1,
      total: 4,
      projectCreatedAt: new Date("2026-12-15T10:03:30Z"),
      now: NOW,
    }),
    { step: "github", state: "todo", place: 1, total: 4, project_age_s: 90 },
  );
});

test("an unknown step or state sends nothing", () => {
  const base = { known: KNOWN, projectCreatedAt: null, now: NOW };
  assert.equal(stepEventProperties({ ...base, step: "retired-step", state: "todo" }), null);
  assert.equal(stepEventProperties({ ...base, step: "traces", state: "next" }), null);
  assert.equal(stepEventProperties({ ...base, step: 3, state: null }), null);
  const odd = stepEventProperties({
    ...base,
    step: "traces",
    state: "todo",
    place: "1",
    total: 1e9,
  });
  assert.deepEqual([odd?.place, odd?.total], [null, null], "nor a place that is no small count");
});

test("without a creation time the age is not guessed; a clock behind it reads as zero", () => {
  assert.equal(
    stepEventProperties({
      step: "traces",
      state: "done",
      known: KNOWN,
      projectCreatedAt: null,
      now: NOW,
    })?.project_age_s,
    null,
  );
  assert.equal(
    stepEventProperties({
      step: "traces",
      state: "done",
      known: KNOWN,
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

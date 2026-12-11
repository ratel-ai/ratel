import assert from "node:assert/strict";
import { test } from "node:test";
import type { StoredRunSteps } from "@/lib/readings/trace-signals/run-steps/types";
import { buildRunSteps } from "@/lib/views/run-steps/model";
import {
  parseSequenceIndex,
  parseTasksView,
  sequenceHref,
  tasksHref,
} from "@/lib/views/run-steps/paths";

const AT = new Date("2026-12-04T09:00:00Z");

const step = (key: string, kind: "tool" | "model" | "step", calls: number, failed = 0) => ({
  key,
  kind,
  label: key.split(":")[1] ?? key,
  calls,
  failed,
  retries: 0,
  medianMs: 100,
});

const FLOWS: StoredRunSteps = {
  version: 1,
  runs: 10,
  spansRead: 40,
  steps: [
    step("tool:fetch", "tool", 12, 3),
    step("model:gpt-5", "model", 10),
    step("step:load", "step", 4),
  ],
  transitions: [
    { from: "tool:fetch", to: "model:gpt-5", n: 6 },
    { from: "tool:fetch", to: "step:load", n: 2 },
    { from: "tool:gone", to: "model:gpt-5", n: 1 },
  ],
  shapes: [
    {
      runs: 6,
      finished: 5,
      medianMs: 2000,
      medianSteps: 2,
      steps: [step("tool:fetch", "tool", 8, 2), step("model:gpt-5", "model", 6)],
    },
    { runs: 4, finished: 4, medianMs: 900, medianSteps: 1, steps: [step("step:load", "step", 4)] },
  ],
};

test("before a reading stored step sequences the page says it is not read yet", () => {
  assert.equal(buildRunSteps("p", null, null).state, "not_read");
});

test("a reading with no runs is empty, not a page of zeros", () => {
  assert.equal(
    buildRunSteps("p", { ...FLOWS, runs: 0, steps: [], shapes: [], transitions: [] }, AT).state,
    "empty",
  );
});

test("shapes, steps and hops read from the stored step sequences", () => {
  const page = buildRunSteps("p", FLOWS, AT);
  assert.equal(page.state, "ready");
  if (page.state !== "ready") return;
  assert.equal(page.shapes[0]?.title, "fetch > gpt-5");
  assert.equal(page.shapes[0]?.runShare, 0.6);
  assert.equal(page.shapes[0]?.finishShare, 5 / 6);
  assert.equal(page.finishShare, 0.9);
  assert.equal(page.steps[0]?.failureShare, 0.25);
  assert.deepEqual(
    page.hops.map((h) => [h.from.label, h.to.label, h.shareOfFrom]),
    [
      ["fetch", "gpt-5", 0.75],
      ["fetch", "load", 0.25],
    ],
    "a hop from a step the page does not list is left out",
  );
});

test("the kinds of step are the ones the spans hold, busiest first", () => {
  const page = buildRunSteps("p", FLOWS, AT);
  assert.ok(page.state === "ready");
  assert.deepEqual(
    page.kinds.map((k) => k.label),
    ["Tool call", "Model call", "Step"],
  );
});

test("own time shows only where steps inside a step take a real share of it", () => {
  const page = buildRunSteps(
    "p",
    {
      ...FLOWS,
      conversations: 4,
      steps: [
        {
          ...step("agent:planner", "tool", 5),
          kind: "agent",
          medianMs: 10_000,
          medianOwnMs: 1_000,
        },
        { ...step("tool:fetch", "tool", 5), medianMs: 300, medianOwnMs: 300 },
        step("model:gpt-5", "model", 5),
      ],
    },
    AT,
  );
  assert.ok(page.state === "ready");
  assert.equal(page.conversations, 4);
  assert.deepEqual(
    page.steps.map((s) => [s.label, s.ownMs]),
    [
      ["planner", 1_000],
      ["fetch", null],
      ["gpt-5", null],
    ],
    "an older reading without own time reads null",
  );
});

test("?view=steps opens Tasks › By steps; anything else reads as the tasks", () => {
  assert.equal(parseTasksView("steps"), "steps");
  assert.equal(parseTasksView(undefined), "tools");
  assert.equal(parseTasksView("other"), "tools");
  assert.equal(parseTasksView(["steps"]), "steps");
});

test("the view and the open sequence live in the URL", () => {
  assert.equal(tasksHref("p"), "/project/p/tasks");
  assert.equal(tasksHref("p", "steps"), "/project/p/tasks?view=steps");
  assert.equal(sequenceHref("p", 0), "/project/p/tasks?view=steps");
  assert.equal(sequenceHref("p", 2), "/project/p/tasks?view=steps&seq=2");
  assert.equal(parseSequenceIndex("2", 5), 2);
  assert.equal(parseSequenceIndex("9", 5), 0, "past the list: the first");
  assert.equal(parseSequenceIndex("x", 5), 0);
});

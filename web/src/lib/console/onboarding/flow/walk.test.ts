import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveFlow, firstRun, type OnboardingFacts, type OnboardingStepId } from "./steps";
import {
  awaitsFirstTrace,
  checklistDone,
  checklistItems,
  checklistVisible,
  dismissedSteps,
  flowHref,
  flowLevel,
  flowStepHref,
  READY,
  READY_OFFERS,
  readyHref,
  selectStep,
  stepAfter,
  stepBefore,
  stepPlace,
  stepperItems,
  withoutStep,
} from "./walk";

const ALL: OnboardingFacts = {
  name: "done",
  github: "running",
  slack: "todo",
  traces: "todo",
  scorer: "done",
  alert: "todo",
  dashboards: "todo",
  sandbox: "todo",
  evals: "todo",
};

function flowOf(facts: OnboardingFacts, skipped: OnboardingStepId[] = []) {
  return deriveFlow(facts, new Set(skipped));
}

test("the stepper lists the flow's steps in its order, hidden steps left out", () => {
  const flow = flowOf(ALL);
  const items = stepperItems(flow, "slack");
  assert.deepEqual(
    items.map((item) => item.id),
    ["name", "traces", "dashboards", "alert", "scorer", "slack", "github", "sandbox", "evals"],
    "backfill and the sample have no fact: hidden",
  );
  assert.equal(items.find((item) => item.id === "slack")?.selected, true);
  assert.equal(items.filter((item) => item.selected).length, 1);
});

test("each stepper item carries the step's state, and the next step reads as next", () => {
  const items = stepperItems(flowOf(ALL, ["slack"]), "traces");
  const state = Object.fromEntries(items.map((item) => [item.id, item.state]));
  assert.equal(state.name, "done");
  assert.equal(state.github, "running");
  assert.equal(state.slack, "skipped");
  assert.equal(state.traces, "next", "the flow's next step");
  assert.equal(state.alert, "todo");
});

test("with every switch off, only the steps that have no switch show", () => {
  const flow = flowOf({
    name: "done",
    slack: "todo",
    traces: "todo",
    scorer: "todo",
    alert: "todo",
    dashboards: "todo",
  });
  assert.deepEqual(
    stepperItems(flow, null).map((item) => item.id),
    ["name", "traces", "dashboards", "alert", "scorer", "slack"],
  );
});

test("the page opens on the step asked for, when the flow shows it", () => {
  const flow = flowOf(ALL);
  assert.equal(selectStep(flow, "alert"), "alert");
  assert.equal(selectStep(flow, "name"), "name", "a done step can be looked at");
});

test("a step that is hidden or unknown opens the next step instead", () => {
  const flow = flowOf(ALL);
  assert.equal(selectStep(flow, "backfill"), "traces", "backfill is hidden here");
  assert.equal(selectStep(flow, "nope"), "traces");
  assert.equal(selectStep(flow, undefined), "traces");
  assert.equal(selectStep(flow, ["alert", "slack"]), "alert", "the first of a repeated param");
});

test("with nothing left to do, the page opens on a running step, else on the last one", () => {
  const running = flowOf({ name: "done", github: "running", traces: "done" });
  assert.equal(selectStep(running, undefined), "github");
  const complete = flowOf({ name: "done", traces: "done", scorer: "todo" }, ["scorer"]);
  assert.equal(selectStep(complete, undefined), "scorer");
});

test("the step after one is the next shown step in order, whatever its state; none after the last", () => {
  const flow = flowOf(ALL);
  assert.equal(stepAfter(flow, "name"), "traces");
  assert.equal(stepAfter(flow, "name"), "traces", "the sample and backfill are hidden: passed");
  assert.equal(stepAfter(flow, "traces"), "dashboards");
  assert.equal(stepAfter(flow, "evals"), null);
});

test("the step before the shown one, among the shown steps; none before the first", () => {
  const flow = flowOf(ALL);
  assert.equal(stepBefore(flow, "traces"), "name");
  assert.equal(stepBefore(flow, "dashboards"), "traces");
  assert.equal(stepBefore(flow, "name"), null);
});

test("a step's place among the shown steps, counted from one", () => {
  const flow = flowOf(ALL);
  assert.deepEqual(stepPlace(flow, "name"), { index: 1, total: 9 });
  assert.deepEqual(stepPlace(flow, "scorer"), { index: 5, total: 9 }, "backfill is hidden");
  assert.deepEqual(stepPlace(flow, "evals"), { index: 9, total: 9 });
});

test("the flow's level is the share of its steps done or skipped; running ones do not count", () => {
  assert.equal(flowLevel(flowOf({ name: "todo", github: "todo" })), 0);
  assert.equal(flowLevel(flowOf({ name: "done", github: "running", slack: "todo" }, [])), 1 / 3);
  assert.equal(flowLevel(flowOf({ name: "done", github: "todo" }, ["github"])), 1);
  assert.equal(flowLevel(deriveFlow({}, new Set())), 0, "no step: nothing done");
});

test("a step's address in the flow names the project and the step", () => {
  assert.equal(flowStepHref("p-1", "traces"), "/onboarding/p-1?step=traces");
  assert.equal(flowStepHref("a b", "slack"), "/onboarding/a%20b?step=slack");
  assert.equal(flowHref("p-1"), "/onboarding/p-1", "no step: the next one");
});

test("the checklist lists the steps left (to do or running), then the skipped ones, never a done one", () => {
  const items = checklistItems(flowOf(ALL, ["slack"]));
  assert.deepEqual(
    items.map((item) => [item.id, item.state]),
    [
      ["traces", "next"],
      ["dashboards", "todo"],
      ["alert", "todo"],
      ["github", "running"],
      ["sandbox", "todo"],
      ["evals", "todo"],
      ["slack", "skipped"],
    ],
  );
});

test("the checklist counts only the steps done: a skipped one is not done", () => {
  const flow = flowOf(ALL, ["slack"]);
  assert.equal(checklistDone(flow), flow.steps.filter((step) => step.state === "done").length);
  assert.ok(!flow.steps.some((step) => step.id === "slack" && step.state === "done"));
});

test("the checklist shows while a step is left to do, once the first trace is in", () => {
  assert.equal(checklistVisible(flowOf({ ...ALL, traces: "done" })), true);
  assert.equal(checklistVisible(flowOf(ALL, ["traces"])), true, "a skipped trace is not awaited");
});

test("the checklist waits for the first trace: the Overview's guide to send it stands alone", () => {
  assert.equal(checklistVisible(flowOf(ALL)), false);
});

test("the checklist hides once the flow is complete", () => {
  const flow = flowOf({ name: "done", traces: "done", scorer: "todo" }, ["scorer"]);
  assert.equal(flow.complete, true);
  assert.equal(checklistVisible(flow), false);
});

test("the checklist hides when only background work is left: nothing in it is the person's to do", () => {
  assert.equal(
    checklistVisible(flowOf({ name: "done", github: "running", traces: "done" })),
    false,
  );
});

test("a step that the page asks for elsewhere is not in the checklist, nor keeps it open", () => {
  const ids = checklistItems(withoutStep(flowOf(ALL), "github")).map((item) => item.id);
  assert.ok(!ids.includes("github") && ids.includes("dashboards"));
  const onlyGitHub = flowOf({ name: "done", traces: "done", github: "todo" });
  assert.equal(checklistVisible(onlyGitHub), true);
  assert.equal(checklistVisible(withoutStep(onlyGitHub, "github")), false);
});

test("dismissing the checklist skips every step left, running ones too, never the name", () => {
  const flow = flowOf(ALL, ["slack"]);
  assert.deepEqual(dismissedSteps(flow), [
    "traces",
    "dashboards",
    "alert",
    "github",
    "sandbox",
    "evals",
  ]);
  const after = flowOf({ ...ALL, github: "todo" }, ["slack", ...dismissedSteps(flow)]);
  assert.equal(after.complete, true);
  assert.equal(checklistVisible(after), false, "a dismissed checklist stays hidden");
});

test("a dismissed step that later gets its data reads as done, and the checklist stays hidden", () => {
  const dismissed = dismissedSteps(flowOf(ALL));
  const later = flowOf({ ...ALL, github: "done", traces: "done" }, dismissed);
  assert.equal(checklistVisible(later), false);
});

test("the first trace is awaited on the steps after its own while it is to do, not when skipped", () => {
  const facts = { name: "done", sample: "todo", traces: "todo", dashboards: "todo" } as const;
  const waiting = deriveFlow(facts, new Set());
  assert.equal(awaitsFirstTrace(waiting, "dashboards"), true);
  assert.equal(awaitsFirstTrace(waiting, "traces"), false);
  assert.equal(awaitsFirstTrace(waiting, "sample"), false, "not asked for yet on a step before");
  const skipped = deriveFlow(facts, new Set(["traces"]));
  assert.equal(awaitsFirstTrace(skipped, "dashboards"), false);
  const arrived = deriveFlow({ ...facts, traces: "done" }, new Set());
  assert.equal(awaitsFirstTrace(arrived, "dashboards"), false);
});

test("the first run's walk ends on the dashboard while the first trace is awaited", () => {
  const first = firstRun(flowOf(ALL));
  assert.deepEqual(stepPlace(first, "dashboards"), { index: 3, total: 3 });
  assert.equal(stepAfter(first, "traces"), "dashboards", "later goes on, never out of the walk");
  assert.equal(stepAfter(first, "dashboards"), null);
  assert.equal(selectStep(first, "scorer"), "traces", "a later step is not in the first run");
});

test("the closing screen has its own address", () => {
  assert.equal(readyHref("p-1"), "/onboarding/p-1?step=ready");
  assert.equal(selectStep(firstRun(flowOf(ALL)), READY), "traces", "it is no step of the flow");
});

test("the closing screen offers Slack and GitHub, and no other step", () => {
  assert.deepEqual([...READY_OFFERS].sort(), ["github", "slack"]);
});

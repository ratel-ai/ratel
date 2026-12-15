import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deriveFlow,
  evalsFact,
  firstRun,
  githubFact,
  isOnboardingStep,
  laterStep,
  ONBOARDING_STEPS,
  sampleFact,
  sandboxFact,
  skippable,
} from "./steps";

test("the steps explain before they ask: the sample, the person's runs, then the rest", () => {
  assert.deepEqual(
    [...ONBOARDING_STEPS],
    [
      "name",
      "sample",
      "traces",
      "backfill",
      "dashboards",
      "alert",
      "scorer",
      "slack",
      "github",
      "sandbox",
      "evals",
    ],
  );
});

test("the first run: name, sample, runs and a dashboard; an alert once a run is in", () => {
  for (const step of ["scorer", "slack", "github", "sandbox", "evals"] as const) {
    assert.equal(laterStep(step), true, step);
  }
  const all = { sample: "todo", backfill: "todo", dashboards: "todo", alert: "todo" } as const;
  const waiting = firstRun(
    deriveFlow({ name: "done", traces: "todo", ...all, scorer: "todo", github: "todo" }, new Set()),
  );
  assert.deepEqual(
    waiting.steps.map((step) => step.id),
    ["name", "sample", "traces", "backfill", "dashboards"],
    "an alert has nothing to watch before the first run",
  );
  const connected = firstRun(
    deriveFlow({ name: "done", traces: "done", ...all, scorer: "todo" }, new Set()),
  );
  assert.deepEqual(
    connected.steps.map((step) => step.id),
    ["name", "sample", "traces", "backfill", "dashboards", "alert"],
  );
  assert.equal(connected.next, "sample");
  assert.equal(connected.complete, false);
});

test("the first run is complete while the steps for later are still to do", () => {
  const flow = deriveFlow({ name: "done", traces: "done", sandbox: "todo" }, new Set());
  assert.equal(flow.complete, false);
  assert.equal(flow.next, "sandbox");
  const first = firstRun(flow);
  assert.equal(first.complete, true);
  assert.equal(first.next, null);
});

test("sample: no card hides the step; with a sample it asks for nothing, so it is done", () => {
  assert.equal(sampleFact(null), undefined);
  assert.equal(sampleFact("open"), "done");
  assert.equal(sampleFact("decided"), "done");
});

test("a step with no fact is hidden: its switch is off, or the edition has none", () => {
  const flow = deriveFlow({ name: "done", traces: "todo" }, new Set());
  assert.deepEqual(
    flow.steps.map((step) => step.id),
    ["name", "traces"],
  );
});

test("the next step is the first one to do; done, running and skipped ones are passed", () => {
  const flow = deriveFlow(
    { name: "done", backfill: "running", sample: "todo", scorer: "todo", alert: "todo" },
    new Set(["sample"]),
  );
  assert.deepEqual(
    flow.steps.map(({ id, state }) => [id, state]),
    [
      ["name", "done"],
      ["sample", "skipped"],
      ["backfill", "running"],
      ["alert", "todo"],
      ["scorer", "todo"],
    ],
  );
  assert.equal(flow.next, "alert");
  assert.equal(flow.complete, false);
});

test("what the data says done stays done, skipped or not", () => {
  const flow = deriveFlow({ name: "done", slack: "done" }, new Set(["slack"]));
  assert.equal(flow.steps[1]?.state, "done");
  assert.equal(flow.complete, true);
});

test("a skipped step that is running reads as running: the work has started", () => {
  const flow = deriveFlow({ name: "done", github: "running" }, new Set(["github"]));
  assert.equal(flow.steps[1]?.state, "running");
});

test("with only running steps left there is no next step and the flow is not complete", () => {
  const flow = deriveFlow({ name: "done", sandbox: "running" }, new Set());
  assert.equal(flow.next, null);
  assert.equal(flow.complete, false);
});

test("every step done or skipped completes the flow", () => {
  const flow = deriveFlow({ name: "done", alert: "todo" }, new Set(["alert"]));
  assert.equal(flow.next, null);
  assert.equal(flow.complete, true);
});

test("a skip of the name step is ignored: there is no project without it", () => {
  assert.equal(skippable("name"), false);
  assert.equal(skippable("slack"), true);
  const flow = deriveFlow({ name: "todo" }, new Set(["name"]));
  assert.equal(flow.steps[0]?.state, "todo");
});

test("isOnboardingStep accepts the step ids only", () => {
  assert.equal(isOnboardingStep("scorer"), true);
  assert.equal(isOnboardingStep("unknown"), false);
});

test("github: no repository is todo, a detection in flight is running, a linked one is done", () => {
  assert.equal(githubFact({ linkedRepositories: 0, codeAgents: 0, detecting: false }), "todo");
  assert.equal(githubFact({ linkedRepositories: 1, codeAgents: 0, detecting: true }), "running");
  assert.equal(githubFact({ linkedRepositories: 1, codeAgents: 2, detecting: true }), "done");
  // The detection ran and found nothing: the repository is linked all the same.
  assert.equal(githubFact({ linkedRepositories: 1, codeAgents: 0, detecting: false }), "done");
});

test("sandbox: a ready version is done, one that is still building is running", () => {
  assert.equal(sandboxFact([]), "todo");
  assert.equal(sandboxFact(["failed"]), "todo");
  assert.equal(sandboxFact(["uploading"]), "running");
  assert.equal(sandboxFact(["preparing", "failed"]), "running");
  assert.equal(sandboxFact(["failed", "ready"]), "done");
  assert.equal(sandboxFact(["retired"]), "todo");
});

test("evals: a finished experiment is done, one that runs is running", () => {
  assert.equal(evalsFact([]), "todo");
  assert.equal(evalsFact(["running"]), "running");
  assert.equal(evalsFact(["running", "completed"]), "done");
});

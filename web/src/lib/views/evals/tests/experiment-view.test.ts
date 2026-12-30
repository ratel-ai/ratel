import assert from "node:assert/strict";
import { test } from "node:test";
import { experimentView } from "../experiment-view";
import { run } from "./runs";

const EVAL = "55555555-5555-4555-8555-555555555555";

/** A run of the eval with one trial for each variant (one with no matrix), by its cost and time. */
function figured(id: string, params: string[], ...usage: Array<[number | null, number]>) {
  const made = run(id, { [EVAL]: { cases: { a: ["pass"] } } });
  made.experiment.evalId = EVAL;
  made.experiment.variants = params.map((model, index) => ({ index, params: { model } }));
  const [trial] = made.trials;
  made.trials = usage.map(([costUsd, durationMs], variant) => ({
    ...trial,
    id: `${id}-${variant}`,
    variant,
    costUsd,
    durationMs,
  }));
  return made;
}

test("a run gives its cost and time, and the change against the baseline of its eval", () => {
  const base = figured("base", [], [0.02, 4_000]);
  const { experiment, trials } = figured("next", [], [0.03, 2_000]);
  const view = experimentView(experiment, trials, "https://x", null, base);
  assert.equal(view.run?.figures.meanCostUsd, 0.03);
  assert.deepEqual(view.run?.variants[0].figures, view.run?.figures);
  assert.equal(view.figuresDelta?.run.comparison?.costChange?.toFixed(3), "0.500");
  assert.equal(view.figuresDelta?.run.comparison?.timeChange, -0.5);
  assert.equal(experimentView(experiment, trials, "https://x").figuresDelta, null);
  const running = { ...experiment, state: "running" as const };
  const early = experimentView(running, trials, "https://x", null, base).figuresDelta;
  assert.equal(early?.run.missing?.reason, "not_completed");
});

test("a matrix gives them for each variant, and no mean for the run", () => {
  const base = figured("base", [], [0.1, 1_000]);
  const { experiment, trials } = figured("next", ["big", "small"], [0.2, 3_000], [null, 500]);
  const view = experimentView(experiment, trials, "https://x", null, base);
  const { run: ofRun } = view;
  assert.deepEqual([ofRun?.figures.meanCostUsd, ofRun?.figures.medianMs], [null, null]);
  assert.deepEqual([ofRun?.figures.totalCostUsd, ofRun?.figures.noCost], [0.2, 1]);
  assert.deepEqual(
    ofRun?.variants.map(({ params, figures }) => [
      params.model,
      figures.meanCostUsd,
      figures.medianMs,
    ]),
    [
      ["big", 0.2, 3_000],
      ["small", null, 500],
    ],
  );
  assert.equal(view.figuresDelta?.run.missing?.reason, "variants");
  assert.deepEqual(
    view.figuresDelta?.variants.map(({ comparison }) => [
      comparison?.costChange,
      comparison?.timeChange,
    ]),
    [
      [1, 2],
      [null, -0.5],
    ],
  );
});

test("a suite run has no figures: its evals can run different agents", () => {
  const { experiment, trials } = run("suite", { [EVAL]: { cases: { a: ["pass"] } } });
  const view = experimentView(experiment, trials, "https://x");
  assert.deepEqual([view.run, view.figuresDelta], [null, null]);
  const base = run("base", { [EVAL]: { cases: { a: ["pass"] } } });
  const against = experimentView(experiment, trials, "https://x", null, base);
  assert.equal(against.figuresDelta?.run.missing?.reason, "suite_run");
});

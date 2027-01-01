import assert from "node:assert/strict";
import { test } from "node:test";
import type { Compared } from "../baseline";
import { runComparison } from "../run-comparison";
import { run } from "./runs";
import { PROJECT_ID } from "./support";

const EVAL = "55555555-5555-4555-8555-555555555555";
const OTHER_EVAL = "88888888-8888-4888-8888-888888888888";
const BEFORE = "66666666-6666-4666-8666-666666666666";
const AFTER = "22222222-2222-4222-8222-222222222222";

test("a run against a completed run of its eval: the verdict, the passing cases and the changed cases", () => {
  const before = run(BEFORE, { [EVAL]: { cases: { a: ["pass"], b: ["pass"], c: ["fail"] } } });
  const after = run(AFTER, { [EVAL]: { cases: { a: ["pass"], b: ["fail"], c: ["pass"] } } });
  const model = runComparison(PROJECT_ID, EVAL, before, after);
  assert.ok(model?.ok);
  assert.equal(model.verdict, "regressed");
  assert.equal(model.beforeRunId, BEFORE);
  assert.equal(model.beforeHref, `/project/${PROJECT_ID}/evals/${EVAL}/runs/${BEFORE}`);
  assert.deepEqual(model.before, { pass: 2, cases: 3 });
  assert.deepEqual(model.after, { pass: 2, cases: 3 });
  assert.deepEqual(model.changed, [
    { name: "b", change: "regressed", before: "pass", after: "fail" },
    { name: "c", change: "improved", before: "fail", after: "pass" },
  ]);
});

test("an added or a removed case shows with no status on the side it is not in", () => {
  const before = run(BEFORE, { [EVAL]: { cases: { a: ["pass"], gone: ["pass"] } } });
  const after = run(AFTER, { [EVAL]: { cases: { a: ["pass"], fresh: ["fail"] } } });
  const model = runComparison(PROJECT_ID, EVAL, before, after);
  assert.ok(model?.ok);
  assert.deepEqual(model.changed, [
    { name: "fresh", change: "added", before: null, after: "fail" },
    { name: "gone", change: "removed", before: "pass", after: null },
  ]);
});

test("the comparison says why when the run itself has not ended", () => {
  const before = run(BEFORE, { [EVAL]: { cases: { a: ["pass"] } } });
  const after = run(AFTER, { [EVAL]: { cases: { a: ["pass"] } } });
  after.experiment.state = "running";
  const model = runComparison(PROJECT_ID, EVAL, before, after);
  assert.ok(model && !model.ok);
  assert.match(model.message, /not ended/);
});

test("no comparison against the run itself, a run of another eval or a run that has not ended", () => {
  const after = run(AFTER, { [EVAL]: { cases: { a: ["pass"] } } });
  assert.equal(runComparison(PROJECT_ID, EVAL, after, after), null);
  const other = run(BEFORE, { [OTHER_EVAL]: { cases: { a: ["pass"] } } });
  assert.equal(runComparison(PROJECT_ID, EVAL, other, after), null);
  const open = run(BEFORE, { [EVAL]: { cases: { a: ["pass"] } } });
  open.experiment.state = "running";
  assert.equal(runComparison(PROJECT_ID, EVAL, open, after), null);
});

/** The run as one run of the eval, with a cost and a time for each trial. */
function figured(id: string, costUsd: number | null, durationMs: number) {
  const made = run(id, { [EVAL]: { cases: { a: ["pass"], b: ["pass"] } } });
  made.experiment.evalId = EVAL;
  for (const trial of made.trials) Object.assign(trial, { costUsd, durationMs });
  return made;
}

test("the comparison has the cost and the time in the words of the pull request comment", () => {
  const model = runComparison(
    PROJECT_ID,
    EVAL,
    figured(BEFORE, 0.032, 4_200),
    figured(AFTER, 0.045, 3_900),
  );
  assert.ok(model?.ok);
  assert.equal(model.verdict, "unchanged", "the figures never change the verdict");
  assert.deepEqual(model.figures, [
    { variant: null, label: null, cost: "$0.032 → $0.045 (+41%)", time: "4.2 s → 3.9 s (−7%)" },
  ]);
});

/** The same as a matrix: one variant for each model, with its cost. */
function matrixOf(id: string, models: Record<string, number>) {
  const made = figured(id, 0, 1_000);
  const trials = made.trials;
  made.experiment.variants = Object.keys(models).map((model, index) => ({
    index,
    params: { model },
  }));
  made.trials = Object.values(models).flatMap((costUsd, variant) =>
    trials.map((trial) => ({ ...trial, variant, costUsd })),
  );
  return made;
}
const figuresOf = (before: Compared, after: Compared) => {
  const model = runComparison(PROJECT_ID, EVAL, before, after);
  assert.ok(model?.ok);
  return model.figures;
};
const SAME_TIME = "1.0 s → 1.0 s (0%)";

test("a matrix compares each variant, and says when the run before has no such variant", () => {
  const after = matrixOf(AFTER, { big: 0.04, small: 0.01 });
  assert.deepEqual(figuresOf(matrixOf(BEFORE, { small: 0.02, old: 1 }), after), [
    {
      variant: 0,
      label: "model=big",
      missing: "The earlier run has no variant with these params.",
    },
    { variant: 1, label: "model=small", cost: "$0.020 → $0.010 (−50%)", time: SAME_TIME },
  ]);
  // The big model was never in this run: a change against the small one would mislead.
  assert.ok("missing" in figuresOf(matrixOf(BEFORE, { small: 0.02 }), after)[0]);
  assert.deepEqual(figuresOf(figured(BEFORE, 0.02, 1_000), after), [
    {
      variant: 0,
      label: "Defaults → model=big",
      cost: "$0.020 → $0.040 (+100%)",
      time: SAME_TIME,
    },
    {
      variant: 1,
      label: "Defaults → model=small",
      cost: "$0.020 → $0.010 (−50%)",
      time: SAME_TIME,
    },
  ]);
});

test("the label names the params that differ between the runs, also when no run has a matrix", () => {
  const plain = (id: string, params: Record<string, unknown>) => {
    const made = figured(id, 0.02, 1_000);
    made.experiment.params = params;
    return made;
  };
  const labelOf = (before: Compared, after: Compared) => figuresOf(before, after)[0].label;
  const [small, large] = ["small", "large"].map((model) => ({ model, tone: "short" }));
  assert.equal(labelOf(plain(BEFORE, small), plain(AFTER, large)), "model=small → model=large");
  assert.equal(
    labelOf(plain(BEFORE, {}), plain(AFTER, { model: "large" })),
    "Defaults → model=large",
  );
  assert.equal(labelOf(plain(BEFORE, small), plain(AFTER, small)), null);
  // Only the earlier run has a matrix, of one model: its params are not the ones of this run.
  const one = matrixOf(BEFORE, { big: 0.02 });
  assert.equal(labelOf(one, plain(AFTER, { model: "small" })), "model=big → model=small");
});

test("one variant shows its params, and a run after a matrix says why it has no figures", () => {
  assert.deepEqual(figuresOf(matrixOf(BEFORE, { big: 0.02 }), matrixOf(AFTER, { small: 0.01 })), [
    {
      variant: null,
      label: "model=big → model=small",
      cost: "$0.020 → $0.010 (−50%)",
      time: SAME_TIME,
    },
  ]);
  const [same] = figuresOf(matrixOf(BEFORE, { big: 1 }), matrixOf(AFTER, { big: 1 }));
  assert.equal(same.label, "model=big");
  const [only, ...rest] = figuresOf(matrixOf(BEFORE, { big: 1, small: 1 }), figured(AFTER, 1, 1));
  assert.deepEqual(rest, []);
  assert.ok("missing" in only);
  assert.match(only.missing, /more than one variant/);
});

test("two suite runs say why they have no change in cost and time", () => {
  const suite = (id: string) => run(id, { [EVAL]: { cases: { a: ["pass"] } } });
  const [only] = figuresOf(suite(BEFORE), suite(AFTER));
  assert.ok("missing" in only);
  assert.match(only.missing, /^No cost and time to compare: a suite run/);
});

test("two variants with the same params keep a line each", () => {
  const after = matrixOf(AFTER, { a: 0.01, b: 0.02 });
  for (const variant of after.experiment.variants) variant.params = { model: "same" };
  assert.deepEqual(
    figuresOf(figured(BEFORE, 0.02, 1_000), after).map(({ variant }) => variant),
    [0, 1],
  );
});

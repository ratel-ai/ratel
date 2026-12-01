import assert from "node:assert/strict";
import { test } from "node:test";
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

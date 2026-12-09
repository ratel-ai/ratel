import assert from "node:assert/strict";
import { test } from "node:test";
import { evalRun } from "../../harness/evals-data";
import { readRun } from "./model";

const trial = (over: Record<string, unknown> = {}) => ({
  trialId: "t1",
  index: 0,
  variant: 0,
  state: "done",
  result: "pass",
  output: "Done.",
  scorers: [{ name: "Answers", gating: true, status: "pass" }],
  ...over,
});

const run = (over: Record<string, unknown> = {}) => ({
  runId: "r1",
  state: "completed",
  counts: { pass: 1, fail: 0, invalid: 0, open: 0 },
  createdAt: "2026-11-11T13:35:00.000Z",
  sandboxName: "support-agent",
  baselineRunId: null,
  evals: [{ score: 1, scorers: [{ name: "Answers", gating: true }] }],
  evalId: "e1",
  variants: [],
  run: { score: 1, variants: [{ index: null, params: {}, score: 1 }] },
  runDelta: null,
  runDeltaRefusal: { reason: "no_baseline", message: "The eval has no pinned baseline." },
  cases: [
    {
      caseId: "c1",
      name: "Refund",
      input: { message: "Money back?" },
      expectedOutput: "A refund.",
      trials: [trial()],
    },
  ],
  ...over,
});

test("a run with no matrix is one variant, This run, with the run's score", () => {
  const model = readRun(run());
  assert.ok(model);
  assert.deepEqual(
    model.variants.map(({ label, score }) => ({ label, score })),
    [{ label: "This run", score: 1 }],
  );
  assert.equal(model.rows[0]?.input, '{"message":"Money back?"}');
  assert.equal(model.rows[0]?.expectedOutput, "A refund.");
  assert.deepEqual(model.rows[0]?.cells[0]?.scorers, { Answers: { pass: 1, rated: 1 } });
  assert.equal(model.deltaNote, "The eval has no pinned baseline.");
});

test("a matrix run has a cell for each variant, each with its own trials and scorer results", () => {
  const model = readRun(
    run({
      variants: [
        { index: 0, params: { model: "haiku" } },
        { index: 1, params: { model: "sonnet" } },
      ],
      run: {
        score: 0.5,
        variants: [
          { index: 0, params: { model: "haiku" }, score: 1 },
          { index: 1, params: { model: "sonnet" }, score: 0 },
        ],
      },
      cases: [
        {
          caseId: "c1",
          name: "Refund",
          input: "Money back?",
          trials: [
            trial(),
            trial({
              trialId: "t2",
              variant: 1,
              result: "fail",
              output: null,
              scorers: [{ name: "Answers", gating: true, status: "fail" }],
            }),
          ],
        },
      ],
    }),
  );
  assert.ok(model);
  assert.deepEqual(
    model.variants.map(({ label, score }) => `${label} ${score}`),
    ["model=haiku 1", "model=sonnet 0"],
  );
  const [first, second] = model.rows[0]?.cells ?? [];
  assert.equal(first?.output, "Done.");
  assert.equal(second?.output, null);
  assert.deepEqual(second?.scorers, { Answers: { pass: 0, rated: 1 } });
  assert.deepEqual(
    second?.trials.map(({ trialId, result }) => `${trialId} ${result}`),
    ["t2 fail"],
  );
});

test("a trial whose agent failed, with no scorer result, fails every scorer column", () => {
  const model = readRun(
    run({
      evals: [
        {
          score: 0,
          scorers: [
            { name: "Answers", gating: true },
            { name: "Fast", gating: false },
          ],
        },
      ],
      cases: [
        {
          caseId: "c1",
          name: "Refund",
          input: null,
          trials: [trial({ result: "fail", scorers: [] })],
        },
      ],
    }),
  );
  assert.deepEqual(model?.rows[0]?.cells[0]?.scorers, {
    Answers: { pass: 0, rated: 1 },
    Fast: { pass: 0, rated: 1 },
  });
  assert.deepEqual(
    model?.scorers.map(({ name, gating }) => `${name} ${gating}`),
    ["Answers true", "Fast false"],
  );
});

test("a run is the baseline when evals_get_run says so: it then has no baseline run", () => {
  // evals_get_run gives no baselineRunId for the baseline itself: there is nothing to compare with.
  assert.equal(readRun(run({ baselineRunId: null, isBaseline: true }))?.isBaseline, true);
  assert.equal(readRun(run({ baselineRunId: "r0", isBaseline: false }))?.isBaseline, false);
  assert.equal(readRun(run({ baselineRunId: null }))?.isBaseline, false);
});

test("data that is not an eval run reads as null", () => {
  assert.equal(readRun(null), null);
  assert.equal(readRun({ runId: "r1" }), null);
});

test("the harness run reads: open trials while it runs, no text when withheld", () => {
  const running = readRun(evalRun(83, { running: true, cases: 8 }));
  assert.ok(running && running.state === "running");
  assert.ok(running.counts.open > 0);
  const withheld = readRun(evalRun(85, { withheld: true }));
  assert.ok(withheld?.contentWithheld);
  assert.ok(withheld.rows.every(({ input, cells }) => input === null && cells[0]?.output === null));
});

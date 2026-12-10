import assert from "node:assert/strict";
import { test } from "node:test";
import { evalComparison } from "../../harness/evals-data";
import { passOf, readComparison } from "./model";

const side = (status: string, output: unknown = null) => ({
  status,
  counts: { pass: status === "pass" ? 2 : 0, fail: status === "fail" ? 2 : 0, invalid: 0, open: 0 },
  output,
});

const data = {
  verdict: "regressed",
  rule: "A case that went from pass to fail is a regression.",
  baselineRunId: "b1",
  baselinePinned: true,
  candidateRunId: "r1",
  changedCases: [
    {
      caseId: "c1",
      name: "Refund",
      change: "regressed",
      baseline: side("pass", "Yes"),
      candidate: side("fail", { reply: "No" }),
    },
    {
      caseId: "c2",
      name: "Late",
      change: "improved",
      baseline: side("fail"),
      candidate: side("pass"),
    },
    { caseId: "c3", name: "New one", change: "added", baseline: null, candidate: side("pass") },
  ],
  excludedMessage: null,
  scorers: [
    {
      evalName: "Refunds",
      name: "Answers",
      gating: true,
      baseline: { pass: 4, fail: 0, notScored: 0, passRate: 1 },
      candidate: { pass: 3, fail: 1, notScored: 0, passRate: 0.75 },
      delta: -0.25,
    },
  ],
  unchangedCases: [{ caseId: "c4", name: "Same", status: "pass" }],
};

test("improved, regressed and unchanged cases are apart, each counted", () => {
  const model = readComparison(data);
  assert.ok(model);
  assert.deepEqual(
    model.changed.regressed?.map(({ name }) => name),
    ["Refund"],
  );
  assert.deepEqual(
    model.changed.improved?.map(({ name }) => name),
    ["Late"],
  );
  assert.deepEqual(
    model.changed.added?.map(({ name }) => name),
    ["New one"],
  );
  assert.deepEqual(
    model.unchanged.map(({ name }) => name),
    ["Same"],
  );
  assert.deepEqual(model.counts, { regressed: 1, improved: 1, unchanged: 1, other: 1 });
});

test("outputs read as text, and a case new in this run has no baseline side", () => {
  const model = readComparison(data);
  assert.equal(model?.changed.regressed?.[0]?.candidate?.output, '{"reply":"No"}');
  assert.equal(model?.changed.added?.[0]?.baseline, null);
});

test("each scorer has its totals in both runs", () => {
  const [scorer] = readComparison(data)?.scorers ?? [];
  assert.equal(passOf(scorer?.baseline ?? null), "4/4");
  assert.equal(passOf(scorer?.candidate ?? null), "3/4");
  assert.equal(scorer?.delta, -0.25);
  assert.equal(passOf(null), "–");
});

test("a comparison without scorer totals (an older server) reads with none", () => {
  const { scorers: _, ...older } = data;
  assert.deepEqual(readComparison(older)?.scorers, []);
});

test("data that is not a comparison reads as null", () => {
  assert.equal(readComparison({ ok: true }), null);
});

test("the harness comparison reads", () => {
  const model = readComparison(evalComparison(93, { cases: 12 }));
  assert.ok(model && model.scorers.length > 0);
  assert.equal(
    model.counts.regressed + model.counts.improved + model.counts.unchanged + model.counts.other,
    12,
  );
});

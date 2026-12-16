import assert from "node:assert/strict";
import { test } from "node:test";
import type { CaseOutcome } from "./domain/result";
import { type ExampleDeps, exampleCase, fixTestExample, textOf } from "./example";
import type { FixTestView } from "./facts";

const outcome = (caseId: string, change: CaseOutcome["change"]): CaseOutcome => ({
  caseId,
  name: `case ${caseId}`,
  change,
  before: "fail",
  after: "pass",
});

test("the example is the first fixed case, else a regressed one, else none", () => {
  assert.equal(
    exampleCase([outcome("a", "unchanged"), outcome("b", "fixed"), outcome("c", "regressed")])
      ?.caseId,
    "b",
  );
  assert.equal(exampleCase([outcome("a", "unchanged"), outcome("c", "regressed")])?.caseId, "c");
  assert.equal(exampleCase([outcome("a", "unchanged")]), null);
});

test("an answer reads as text: a string as it is, an object's text field, else JSON, cut", () => {
  assert.equal(textOf("Hello", 100), "Hello");
  assert.equal(textOf({ text: "From text" }, 100), "From text");
  assert.equal(textOf({ output: "From output" }, 100), "From output");
  assert.equal(textOf({ a: 1 }, 100), '{"a":1}');
  assert.equal(textOf(null, 100), null);
  assert.equal(textOf("x".repeat(20), 10), `${"x".repeat(10)}…`);
});

const VIEW = {
  state: "done",
  cases: [outcome("c1", "fixed")],
  caseTrials: { c1: { versionId: "ver-1", baseline: "t-base", candidate: "t-cand" } },
  trialLinks: { c1: "/trial/cand" },
} as unknown as FixTestView;

function deps(over: Partial<ExampleDeps> = {}): ExampleDeps {
  return {
    caseVersion: async () => ({ input: { question: "Where do I set the project ID?" } }),
    trialEvidence: async (_projectId, trialId) => ({
      output: trialId === "t-base" ? "In project settings." : "Open Settings, then General.",
    }),
    ...over,
  };
}

test("the example has the case's input, the current answer and the candidate's", async () => {
  const example = await fixTestExample("p", VIEW, deps());
  assert.deepEqual(example, {
    caseName: "case c1",
    change: "fixed",
    input: "Where do I set the project ID?",
    current: "In project settings.",
    candidate: "Open Settings, then General.",
    candidateHref: "/trial/cand",
  });
});

test("no candidate trial: only the current answer", async () => {
  const view = {
    ...VIEW,
    caseTrials: { c1: { versionId: "ver-1", baseline: "t-base", candidate: null } },
  } as unknown as FixTestView;
  const example = await fixTestExample("p", view, deps());
  assert.equal(example?.current, "In project settings.");
  assert.equal(example?.candidate, null);
});

test("a test that is not done, or with no changed case, has no example", async () => {
  assert.equal(
    await fixTestExample("p", { ...VIEW, state: "running" } as FixTestView, deps()),
    null,
  );
  assert.equal(
    await fixTestExample(
      "p",
      { ...VIEW, cases: [outcome("c1", "unchanged")] } as FixTestView,
      deps(),
    ),
    null,
  );
});

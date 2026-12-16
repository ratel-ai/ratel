import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComparedCase, Comparison } from "@/lib/views/evals/domain/compare";
import { MIN_TEST_CASES, type SideRuns, type TestRecord, testResult } from "./result";

const BASE = "ver-base";
const CAND = "ver-cand";

const RECORD: TestRecord = {
  id: "test-1",
  testKey: "key-1",
  status: "completed",
  refusal: null,
  promptName: "support",
  evalId: "eval-1",
  evalName: "Refunds",
  trials: 1,
  baseline: { versionId: BASE, label: "v3", experimentId: "exp-b" },
  candidate: { versionId: CAND, label: "candidate on v3", experimentId: "exp-c" },
};

function side(
  versionId: string,
  n: number,
  over: Partial<SideRuns["runs"][number]> = {},
): SideRuns {
  return {
    state: "completed",
    runs: Array.from({ length: n }, (_, i) => ({
      trialId: `t-${versionId}-${i}`,
      sandboxRunId: `run-${versionId}-${i}`,
      reads: [{ ok: true, prompts: [{ name: "support", versionId, pinned: true }] }],
      ...over,
    })),
  };
}

function cases(changes: ComparedCase["change"][]): ComparedCase[] {
  return changes.map((change, i) => ({
    caseId: `case-${i}`,
    name: `case ${i}`,
    change,
    baseline: null,
    candidate: null,
  }));
}

function comparison(changes: ComparedCase["change"][]): Comparison {
  return {
    ok: true,
    verdict: changes.includes("regressed") ? "regressed" : "improved",
    rule: "",
    cases: cases(changes),
    excluded: [],
    excludedMessage: null,
  };
}

const PASSING = {
  test: RECORD,
  currentKey: "key-1",
  baseline: side(BASE, 6),
  candidate: side(CAND, 6),
  comparison: comparison([
    "improved",
    "improved",
    "unchanged",
    "unchanged",
    "unchanged",
    "unchanged",
  ]),
};

test("every gate passes: verified versions, current inputs, enough cases, no regression", () => {
  const result = testResult(PASSING);
  assert.equal(result.state, "done");
  assert.equal(result.passed, true);
  assert.deepEqual(
    result.gates.map((gate) => [gate.code, gate.ok]),
    [
      ["versions", true],
      ["inputs", true],
      ["coverage", true],
      ["regressions", true],
      ["gain", true],
    ],
  );
  assert.deepEqual(
    result.changed.fixed.map((one) => one.name),
    ["case 0", "case 1"],
  );
  assert.equal(result.coverage.compared, 6);
  assert.match(result.method?.text ?? "", /Refunds.*v3.*candidate on v3/);
});

test("runs that used the code fallback fail the version gate, with the counts", () => {
  const result = testResult({
    ...PASSING,
    candidate: side(CAND, 6, { reads: [] }),
  });
  const gate = result.gates.find((one) => one.code === "versions");
  assert.equal(gate?.ok, false);
  assert.equal(result.passed, false);
  assert.match(gate?.text ?? "", /6 of 6 candidate runs.*code fallback/);
});

test("a run that read another version fails the version gate", () => {
  const result = testResult({ ...PASSING, candidate: side(BASE, 6) });
  const gate = result.gates.find((one) => one.code === "versions");
  assert.equal(gate?.ok, false);
  assert.match(gate?.text ?? "", /another version/);
});

test("too few compared cases fail the coverage gate, and inconclusive cases do not count", () => {
  const result = testResult({
    ...PASSING,
    comparison: comparison(["improved", "unchanged", "unchanged", "inconclusive", "inconclusive"]),
  });
  const gate = result.gates.find((one) => one.code === "coverage");
  assert.equal(gate?.ok, false);
  assert.equal(
    gate?.text,
    `Only 3 of ${MIN_TEST_CASES} required cases were compared on both runs.`,
  );
});

test("a regressed case fails the regression gate and is listed", () => {
  const result = testResult({
    ...PASSING,
    comparison: comparison([
      "regressed",
      "regressed",
      "improved",
      "unchanged",
      "unchanged",
      "unchanged",
    ]),
  });
  const gate = result.gates.find((one) => one.code === "regressions");
  assert.equal(gate?.ok, false);
  assert.equal(gate?.text, "2 cases regressed: case 0, case 1.");
  assert.deepEqual(
    result.changed.regressed.map((one) => one.name),
    ["case 0", "case 1"],
  );
});

test("a test of an older key is stale", () => {
  const result = testResult({ ...PASSING, currentKey: "key-2" });
  assert.equal(result.gates.find((one) => one.code === "inputs")?.ok, false);
  assert.equal(result.passed, false);
});

test("a running, a refused and a missing test say what comes next", () => {
  const running = testResult({
    ...PASSING,
    test: { ...RECORD, status: "running" },
    comparison: null,
    candidate: { state: "running", runs: [] },
  });
  assert.equal(running.state, "running");
  assert.equal(running.passed, false);
  const refused = testResult({
    ...PASSING,
    test: {
      ...RECORD,
      status: "refused",
      refusal: {
        code: "limit_reached",
        message: "The limit sandbox_runs_per_day (10) is reached.",
      },
    },
  });
  assert.equal(refused.state, "refused");
  assert.match(refused.nextAction, /sandbox_runs_per_day/);
  const none = testResult({
    test: null,
    currentKey: "k",
    baseline: null,
    candidate: null,
    comparison: null,
  });
  assert.equal(none.state, "none");
});

test("property: over every mix of up to 6 cases, the test passes only when every gate passes, never with a regression", () => {
  const kinds: ComparedCase["change"][] = ["regressed", "improved", "unchanged", "inconclusive"];
  const mixes: ComparedCase["change"][][] = [[]];
  for (let size = 1; size <= 6; size += 1) {
    for (const mix of mixes.filter((one) => one.length === size - 1)) {
      for (const kind of kinds) mixes.push([...mix, kind]);
    }
  }
  for (const changes of mixes) {
    for (const fallback of [false, true]) {
      for (const stale of [false, true]) {
        const result = testResult({
          ...PASSING,
          currentKey: stale ? "other" : "key-1",
          candidate: fallback ? side(CAND, 3, { reads: [] }) : side(CAND, 3),
          comparison: comparison(changes),
        });
        assert.equal(
          result.passed,
          result.gates.every((gate) => gate.ok),
        );
        if (changes.includes("regressed") || fallback || stale) assert.equal(result.passed, false);
        const valid = changes.filter((one) => one !== "inconclusive").length;
        if (valid < MIN_TEST_CASES) assert.equal(result.passed, false);
        if (!changes.includes("improved")) assert.equal(result.passed, false);
      }
    }
  }
});

test("no fixed case fails the gain gate: the eval may not use the prompt, or the change does nothing", () => {
  const result = testResult({
    ...PASSING,
    comparison: comparison(["unchanged", "unchanged", "unchanged", "unchanged", "unchanged"]),
  });
  const gate = result.gates.find((one) => one.code === "gain");
  assert.equal(gate?.ok, false);
  assert.equal(result.passed, false);
});

test("a case that passed on the baseline and has no valid trial on the candidate is a regression", () => {
  const broke: ComparedCase = {
    caseId: "case-x",
    name: "case x",
    change: "inconclusive",
    baseline: {
      versionId: "v",
      number: 1,
      status: "pass",
      counts: { pass: 1, fail: 0, invalid: 0, open: 0 },
    },
    candidate: {
      versionId: "v",
      number: 1,
      status: "invalid",
      counts: { pass: 0, fail: 0, invalid: 1, open: 0 },
    },
  };
  const base = comparison(["improved", "unchanged", "unchanged", "unchanged", "unchanged"]);
  const result = testResult({ ...PASSING, comparison: { ...base, cases: [...base.cases, broke] } });
  assert.deepEqual(
    result.changed.regressed.map((one) => one.name),
    ["case x"],
  );
  assert.equal(result.gates.find((one) => one.code === "regressions")?.ok, false);
});

test("each compared case keeps its pass state before and after, for the card's tick cells", () => {
  const side = (status: "pass" | "fail" | "invalid") => ({
    versionId: "v",
    number: 1,
    status,
    counts: { pass: 0, fail: 0, invalid: 0, open: 0 },
  });
  const compared: ComparedCase[] = [
    { caseId: "a", name: "a", change: "improved", baseline: side("fail"), candidate: side("pass") },
    {
      caseId: "b",
      name: "b",
      change: "regressed",
      baseline: side("pass"),
      candidate: side("fail"),
    },
    {
      caseId: "c",
      name: "c",
      change: "unchanged",
      baseline: side("pass"),
      candidate: side("pass"),
    },
    {
      caseId: "d",
      name: "d",
      change: "inconclusive",
      baseline: side("pass"),
      candidate: side("invalid"),
    },
    { caseId: "e", name: "e", change: "added", baseline: null, candidate: side("pass") },
  ];
  const result = testResult({
    ...PASSING,
    comparison: { ...comparison([]), cases: compared },
  });
  assert.deepEqual(
    result.cases.map((one) => [one.caseId, one.change, one.before, one.after]),
    [
      ["a", "fixed", "fail", "pass"],
      ["b", "regressed", "pass", "fail"],
      ["c", "unchanged", "pass", "pass"],
      ["d", "regressed", "pass", "invalid"],
    ],
  );
});

test("a test that is not done has no compared cases", () => {
  assert.deepEqual(testResult({ ...PASSING, test: null }).cases, []);
  assert.deepEqual(testResult({ ...PASSING, comparison: null }).cases, []);
});

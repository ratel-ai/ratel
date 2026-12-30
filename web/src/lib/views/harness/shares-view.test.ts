import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_MEASURE_ANSWERS } from "./measure";
import { MAX_AGENT_ANSWERS } from "./plan";
import { shapleyOf } from "./shapley";
import type { HarnessShares } from "./shares";
import { sharesView } from "./shares-view";
import type { CandidateKind, CaseResult } from "./types";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const CASES = 100;
/** The first `count` cases pass, after `from`. */
const passing = (count: number, from = 0): CaseResult[] =>
  Array.from({ length: CASES }, (_, index) => ({
    caseId: `case-${String(index).padStart(3, "0")}`,
    result: index >= from && index < from + count ? "pass" : "fail",
  }));
const both: CandidateKind[] = ["prompt", "playbook"];

function sharesWith(over: Partial<HarnessShares>, scores = [47, 79, 58, 77]): HarnessShares {
  const parts: CandidateKind[][] = [[], ["prompt"], ["playbook"], both];
  const found = shapleyOf(
    both,
    parts.map((some, index) => ({ parts: some, results: passing(scores[index] ?? 0) })),
    "seed",
  );
  assert.ok(found);
  return {
    gains: [],
    result: {
      ...found,
      runId: "run",
      measuredAt: new Date(0),
      versions: parts.map((some, index) => ({
        parts: some,
        passed: scores[index] ?? 0,
        scored: CASES,
        passRate: (scores[index] ?? 0) / CASES,
        interval: null,
        reused: 0,
      })),
    },
    stale: null,
    open: null,
    problem: null,
    canMeasure: true,
    maxAgentAnswers: MAX_MEASURE_ANSWERS,
    ...over,
  };
}

test("the page says the overall score and the share of each part, and the shares add up", () => {
  const { result } = sharesView(PROJECT, sharesWith({}));
  // Prompt: (32 + 19) / 2 = 25.5. Playbook: (11 − 2) / 2 = 4.5. Together 30.
  assert.match(
    result?.summary ?? "",
    /^Overall score 47% to 77%: prompt \+2[56] points, playbook \+[45] points$/,
  );
  const [prompt, playbook] = result?.parts ?? [];
  assert.equal((prompt?.share.points ?? 0) + (playbook?.share.points ?? 0), 30);
  assert.equal(playbook?.onTop.text, "−2 points");
  assert.equal(playbook?.onTop.label, "With the new prompt in place");
  assert.equal(playbook?.onTop.proven, false, "the test cannot tell 2 of 100");
  assert.equal(prompt?.share.proven, true);
  assert.match(result?.about ?? "", /100 test cases .* not about live traffic/);
});

test("a harmful part has a negative share", () => {
  const { result } = sharesView(PROJECT, sharesWith({}, [50, 90, 20, 60]));
  assert.equal(result?.parts[1]?.share.text, "−30 points");
  assert.equal(result?.parts[1]?.share.proven, true);
});

test("a changed part marks the values out of date", () => {
  const { result } = sharesView(PROJECT, sharesWith({ stale: "playbook" }));
  assert.equal(result?.stale, "Out of date: the playbook changed after this measurement.");
});

test("one improved part shows its gain and no share", () => {
  const gain = {
    part: "prompt",
    runId: "r",
    before: 0.42,
    after: 0.83,
    better: 26,
    worse: 1,
  } as const;
  const view = sharesView(PROJECT, sharesWith({ result: null, gains: [gain], canMeasure: false }));
  assert.equal(view.result, null);
  assert.equal(view.gains[0]?.text, "42% to 83% of the test cases of its own run (+41 points).");
  assert.match(view.next ?? "", /Improve the playbook too/);
});

test("a person sees the most that a measurement needs before the start", () => {
  const view = sharesView(PROJECT, sharesWith({ result: null }));
  assert.match(view.limit, /at most 240 agent answers, and less/);
  assert.equal(MAX_MEASURE_ANSWERS, MAX_AGENT_ANSWERS, "the cost of a run is the cost of this too");
});

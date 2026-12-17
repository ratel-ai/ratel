import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type EvalResult,
  type FixStage,
  fixStage,
  type RequestDecision,
  readyDecisionOf,
  requestNeed,
  type StageInput,
} from "./stage";

const base: StageInput = {
  archived: false,
  draft: null,
  evals: [],
  approved: false,
  handedOff: false,
  shipped: false,
  measuring: false,
};

const done = (verdict: string, over: Partial<EvalResult> = {}): EvalResult => ({
  id: `run-${verdict}`,
  status: "completed",
  verdict,
  stale: false,
  ...over,
});

const stageOf = (over: Partial<StageInput>): FixStage => fixStage({ ...base, ...over }).stage;

test("a fix with no draft and no eval is drafted and says it is not tested", () => {
  const result = fixStage(base);
  assert.equal(result.stage, "drafted");
  assert.deepEqual(
    result.attention.map((item) => item.code),
    ["not_tested"],
  );
  assert.equal(requestNeed(result, "approve"), null);
});

test("a draft that is being written keeps the fix drafted", () => {
  assert.equal(stageOf({ draft: { id: "d1", status: "drafting" } }), "drafted");
});

test("a queued or running eval makes the fix testing", () => {
  assert.equal(
    stageOf({ evals: [{ ...done("better"), status: "queued", verdict: null }] }),
    "testing",
  );
  assert.equal(
    stageOf({ evals: [done("better"), { ...done("better"), id: "r2", status: "running" }] }),
    "testing",
  );
});

test("a fix is ready only when every latest eval says better and none is stale", () => {
  const ready = fixStage({ ...base, evals: [done("better"), { ...done("better"), id: "r2" }] });
  assert.equal(ready.stage, "ready");
  assert.deepEqual(requestNeed(ready, "approve")?.decision, "approve");
  assert.equal(stageOf({ evals: [done("better"), done("same")] }), "revising");
  assert.equal(stageOf({ evals: [done("better", { stale: true })] }), "drafted");
});

test("a worse, same, unreliable or failed eval sends the fix back to revising", () => {
  for (const verdict of ["worse", "same", "unreliable", "a-verdict-added-later"]) {
    assert.equal(stageOf({ evals: [done(verdict)] }), "revising", verdict);
  }
  assert.equal(
    stageOf({ evals: [{ ...done("better"), status: "failed", verdict: null }] }),
    "revising",
  );
  assert.equal(stageOf({ draft: { id: "d1", status: "failed" } }), "revising");
});

test("a fix is blocked when a person must give something: budget, or runs to test on", () => {
  const budget = fixStage({ ...base, draft: { id: "d1", status: "budget_refused" } });
  assert.equal(budget.stage, "blocked");
  assert.equal(requestNeed(budget, "approve")?.decision, "input");
  assert.equal(requestNeed(budget, "handoff")?.decision, "input");
  assert.match(requestNeed(budget, "approve")?.question ?? "", /budget/i);
  assert.equal(stageOf({ evals: [done("too-few")] }), "blocked");
  assert.equal(stageOf({ evals: [done("unsupported")] }), "blocked");
});

test("a ready fix that Ratel does not apply asks for a hand-off to a coding agent, not an approval", () => {
  const ready = fixStage({ ...base, evals: [done("better")] });
  const need = requestNeed(ready, "handoff");
  assert.equal(need?.decision, "handoff");
  assert.match(need?.question ?? "", /coding agent/);
  assert.doesNotMatch(need?.question ?? "", /approve/i);
  // A fix of any source of today goes to the person's coding agent.
  for (const source of ["craft", "rewrite", "issue", "intent", "session"]) {
    assert.equal(readyDecisionOf(source), "handoff", source);
  }
  // A prompt edit is applied by Ratel: it keeps its approval.
  assert.equal(readyDecisionOf("prompt"), "approve");
});

test("an approved fix is applying until a shipment is recorded, then shipped or measuring", () => {
  assert.equal(stageOf({ evals: [done("better")], approved: true }), "applying");
  assert.equal(stageOf({ approved: true, shipped: true }), "shipped");
  assert.equal(stageOf({ approved: true, shipped: true, measuring: true }), "measuring");
});

test("a handed-off fix is handed_off, never applying and never shipped, until a shipment", () => {
  assert.equal(stageOf({ evals: [done("better")], handedOff: true }), "handed_off");
  assert.notEqual(stageOf({ evals: [done("better")], handedOff: true }), "applying");
  assert.equal(stageOf({ handedOff: true, shipped: true }), "shipped");
  assert.equal(stageOf({ handedOff: true, shipped: true, measuring: true }), "measuring");
  assert.equal(stageOf({ handedOff: true, archived: true }), "archived");
  assert.equal(requestNeed(fixStage({ ...base, handedOff: true }), "handoff"), null);
});

test("only applying, handed_off, shipped and measuring stages need no request; ready and blocked need one", () => {
  const needs = new Map<FixStage, RequestDecision | null>();
  for (const input of allInputs()) {
    const result = fixStage(input);
    const need = requestNeed(result, "approve")?.decision ?? null;
    const seen = needs.get(result.stage);
    if (seen !== undefined) assert.equal(need, seen, result.stage);
    needs.set(result.stage, need);
  }
  assert.equal(needs.get("ready"), "approve");
  assert.equal(needs.get("blocked"), "input");
  for (const stage of [
    "drafted",
    "testing",
    "revising",
    "applying",
    "handed_off",
    "shipped",
    "measuring",
    "archived",
  ] as const) {
    assert.equal(needs.get(stage) ?? null, null, stage);
  }
});

test("properties over every input: archive wins, shipped needs a shipment, ready needs all better", () => {
  let count = 0;
  for (const input of allInputs()) {
    count += 1;
    const { stage, attention } = fixStage(input);
    if (input.archived) assert.equal(stage, "archived");
    // Shipped only from a recorded shipment: an approval or anything else is never shipped.
    if (stage === "shipped" || stage === "measuring") assert.equal(input.shipped, true);
    if (input.shipped && !input.archived) assert.ok(stage === "shipped" || stage === "measuring");
    // A hand-off is not an apply: Ratel applies nothing that was handed off.
    if (stage === "applying") assert.equal(input.handedOff, false);
    if (stage === "handed_off") assert.ok(input.handedOff && !input.shipped && !input.archived);
    if (input.handedOff && !input.shipped && !input.archived) assert.equal(stage, "handed_off");
    if (stage === "ready") {
      assert.ok(input.evals.length > 0);
      assert.ok(input.evals.every((run) => run.status === "completed" && run.verdict === "better"));
      assert.ok(input.evals.every((run) => !run.stale));
      assert.equal(input.approved, false);
      assert.equal(input.handedOff, false);
      assert.deepEqual(attention, []);
    }
    if (stage === "blocked" || stage === "revising" || stage === "drafted") {
      assert.ok(attention.length > 0, `${stage} says what is missing`);
    }
    // Pure: the same input gives the same answer.
    assert.deepEqual(fixStage(input), fixStage(input));
  }
  assert.ok(count > 1000);
});

function* allInputs(): Generator<StageInput> {
  const drafts: StageInput["draft"][] = [
    null,
    { id: "d", status: "drafting" },
    { id: "d", status: "ready" },
    { id: "d", status: "budget_refused" },
    { id: "d", status: "failed" },
  ];
  const runs: EvalResult[] = [
    { id: "q", status: "queued", verdict: null, stale: false },
    { id: "f", status: "failed", verdict: null, stale: false },
    ...["better", "same", "worse", "too-few", "unsupported", "unreliable"].flatMap((verdict) => [
      done(verdict),
      done(verdict, { id: `${verdict}-stale`, stale: true }),
    ]),
  ];
  const evalSets: EvalResult[][] = [[]];
  for (const a of runs) {
    evalSets.push([a]);
    for (const b of runs) evalSets.push([a, { ...b, id: `${b.id}-2` }]);
  }
  for (const archived of [false, true])
    for (const draft of drafts)
      for (const evals of evalSets)
        for (const [approved, handedOff] of [
          [false, false],
          [true, false],
          [false, true],
        ] as const)
          for (const shipped of [false, true])
            for (const measuring of shipped ? [false, true] : [false])
              yield { archived, draft, evals, approved, handedOff, shipped, measuring };
}

/* — Prompt edits (RTL-2303) ——————————————————————————————————————————————————— */

const prompt = (over: Partial<NonNullable<StageInput["prompt"]>> = {}): StageInput["prompt"] => ({
  baseMoved: false,
  pullRequestOpen: false,
  blockedReason: null,
  budgetRefused: false,
  ...over,
});

test("an open pull request with a prompt edit is applying, never shipped", () => {
  assert.equal(stageOf({ prompt: prompt({ pullRequestOpen: true }) }), "applying");
  assert.equal(stageOf({ prompt: prompt({ pullRequestOpen: true }), shipped: true }), "shipped");
});

test("a prompt edit that cannot be applied is blocked with its reason, and asks for input", () => {
  const result = fixStage({
    ...base,
    prompt: prompt({ blockedReason: "Link the repository to open a pull request." }),
  });
  assert.equal(result.stage, "blocked");
  assert.deepEqual(result.attention, [
    { code: "apply_blocked", text: "Link the repository to open a pull request." },
  ]);
  assert.equal(requestNeed(result, "approve")?.decision, "input");
});

test("a prompt edit on a base that is no longer live is revising, even after good evals", () => {
  const result = fixStage({
    ...base,
    evals: [done("better")],
    prompt: prompt({ baseMoved: true }),
  });
  assert.equal(result.stage, "revising");
  assert.deepEqual(
    result.attention.map((item) => item.code),
    ["prompt_base_moved"],
  );
  assert.match(result.attention[0]?.text ?? "", /live prompt changed since this draft/);
});

test("a prompt edit refused by the budget is blocked", () => {
  assert.equal(stageOf({ prompt: prompt({ budgetRefused: true }) }), "blocked");
});

test("archive still wins over a prompt edit's state", () => {
  assert.equal(stageOf({ archived: true, prompt: prompt({ pullRequestOpen: true }) }), "archived");
});

/* — Fix tests (RTL-2304) ———————————————————————————————————————————————————————— */

const gate = (code: string, ok: boolean, text = `${code} text`) => ({ code, ok, text });
const tested = (over: Partial<NonNullable<StageInput["test"]>> = {}): StageInput["test"] => ({
  state: "done",
  passed: true,
  gates: [
    gate("versions", true),
    gate("inputs", true),
    gate("coverage", true),
    gate("regressions", true),
  ],
  nextAction: "Every gate passes.",
  ...over,
});

test("a prompt edit whose test passes every gate is ready, and asks for approval", () => {
  const result = fixStage({ ...base, prompt: prompt(), test: tested() });
  assert.equal(result.stage, "ready");
  assert.equal(requestNeed(result, readyDecisionOf("prompt"))?.decision, "approve");
});

test("a running test makes the fix testing; a refused or missing one blocks it with the reason", () => {
  assert.equal(
    stageOf({ prompt: prompt(), test: tested({ state: "running", passed: false, gates: [] }) }),
    "testing",
  );
  const refused = fixStage({
    ...base,
    prompt: prompt(),
    test: tested({
      state: "refused",
      passed: false,
      gates: [],
      nextAction: "The limit sandbox_runs_per_day is reached.",
    }),
  });
  assert.equal(refused.stage, "blocked");
  assert.deepEqual(
    refused.attention.map((item) => item.code),
    ["test_refused"],
  );
  assert.match(refused.attention[0]?.text ?? "", /sandbox_runs_per_day/);
  const none = fixStage({
    ...base,
    prompt: prompt(),
    test: tested({
      state: "none",
      passed: false,
      gates: [],
      nextAction: "No sandbox eval covers the prompt.",
    }),
  });
  assert.equal(none.stage, "blocked");
  assert.deepEqual(
    none.attention.map((item) => item.code),
    ["test_no_eval"],
  );
});

test("each failed gate is its own attention item: fallback and coverage block, a regression revises", () => {
  const blocked = fixStage({
    ...base,
    prompt: prompt(),
    test: tested({
      passed: false,
      gates: [
        gate("versions", false, "Both runs used the code fallback."),
        gate("inputs", true),
        gate("coverage", false, "Only 3 of 5 required cases were compared on both runs."),
        gate("regressions", false, "2 cases regressed: a, b."),
      ],
    }),
  });
  assert.equal(blocked.stage, "blocked");
  assert.deepEqual(
    blocked.attention.map((item) => [item.code, item.text]),
    [
      ["test_versions", "Both runs used the code fallback."],
      ["test_coverage", "Only 3 of 5 required cases were compared on both runs."],
      ["test_regressed", "2 cases regressed: a, b."],
    ],
  );
  const revising = fixStage({
    ...base,
    prompt: prompt(),
    test: tested({
      passed: false,
      gates: [gate("versions", true), gate("regressions", false, "1 case regressed: a.")],
    }),
  });
  assert.equal(revising.stage, "revising");
  assert.deepEqual(
    revising.attention.map((item) => item.code),
    ["test_regressed"],
  );
});

test("a stale test keeps the fix drafted until the new test runs, whatever its gates", () => {
  const result = fixStage({
    ...base,
    prompt: prompt(),
    test: tested({
      passed: false,
      gates: [gate("inputs", false, "out of date"), gate("regressions", false)],
    }),
  });
  assert.equal(result.stage, "drafted");
  assert.deepEqual(
    result.attention.map((item) => item.code),
    ["test_stale"],
  );
});

test("a test never overrides a pull request, a blocked apply or a moved base", () => {
  assert.equal(stageOf({ prompt: prompt({ pullRequestOpen: true }), test: tested() }), "applying");
  assert.equal(stageOf({ prompt: prompt({ baseMoved: true }), test: tested() }), "revising");
  assert.equal(stageOf({ prompt: prompt({ blockedReason: "x" }), test: tested() }), "blocked");
  assert.equal(stageOf({ prompt: prompt(), test: tested(), archived: true }), "archived");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { causeProof, fixProof } from "./proof";
import type { Problem, ProblemKind } from "./types";

/** A fix is shown only with a proof: the fixed state already working somewhere in the project's own traces. */

const problem = (
  kind: ProblemKind,
  metrics: Problem["metrics"],
  over: Partial<Problem> = {},
): Pick<Problem, "kind" | "toolIds" | "calls" | "metrics" | "hint" | "error" | "tier"> => ({
  kind,
  toolIds: ["t"],
  calls: 40,
  metrics,
  ...over,
});

test("another harness proves a fix only for the same work: the same tools, the tool's share of them alike", () => {
  const same = {
    segment: "codex",
    otherSegments: "claude",
    otherRate: 0.02,
    otherCalls: 27_000,
    toolShare: 0.55,
    otherToolShare: 0.7,
    missingToolsShare: 0.02,
  };
  assert.equal(fixProof(problem("segment_outlier", same))?.kind, "other_segment");
  assert.equal(
    fixProof(problem("segment_outlier", { ...same, missingToolsShare: 0.3 })),
    null,
    "it lacks tools the others use: its work goes elsewhere",
  );
  assert.equal(
    fixProof(problem("segment_outlier", { ...same, toolShare: 0.03, otherToolShare: 0.003 })),
    null,
    "the tool is ten times its share of the work",
  );
  // In the harness itself: turned down at once, and the next call worked.
  const corrected = fixProof(
    problem("segment_outlier", {
      segment: "codex",
      segmentFailures: 19,
      fastRejectShare: 0.63,
      nextWorked: 14,
      missingToolsShare: 0.3,
    }),
  );
  assert.equal(corrected?.kind, "corrected_call");
});

test("the days before a change, sessions that did the step first, a limit kept, a corrected call: each a proof, each with a floor", () => {
  assert.equal(
    fixProof(
      problem("change_point", { measure: "failures", since: 0, before: 0.03, beforeCalls: 1_176 }),
    )?.kind,
    "before_change",
  );
  assert.equal(
    fixProof(
      problem("change_point", { measure: "failures", since: 0, before: 0.03, beforeCalls: 4 }),
    ),
    null,
  );
  // Doing the step first must at least halve the failures, over enough calls on both sides.
  const step = {
    siblings: "edit_brief",
    stepFirstCalls: 635,
    stepFirstRate: 0.011,
    withoutStepCalls: 156,
    withoutStepRate: 0.29,
  };
  assert.equal(fixProof(problem("recovery_path", step))?.kind, "step_first");
  assert.equal(
    fixProof(problem("recovery_path", { ...step, stepFirstRate: 0.015, withoutStepRate: 0.023 })),
    null,
    "no better with the step",
  );
  assert.equal(
    fixProof(problem("recovery_path", { ...step, withoutStepCalls: 5 })),
    null,
    "too few without it",
  );
  // A limit the error names, kept by the calls that worked.
  const limit = { hint: { limit: { value: 10_000, unit: "characters" as const } } };
  assert.match(
    fixProof(problem("error_group", { workedArgsBytes: 45, failedArgsBytes: 11_000 }, limit))!.text,
    /sent 45 bytes of arguments at the median; the ones that failed, 11 KB/,
  );
  assert.equal(
    fixProof(problem("error_group", { workedArgsBytes: 12_000, failedArgsBytes: 11_000 }, limit)),
    null,
  );
  assert.equal(
    fixProof(problem("error_group", { rejectedAtOnceShare: 1, recovered: 32 }, { calls: 57 }))
      ?.kind,
    "corrected_call",
  );
  assert.equal(
    fixProof(problem("error_group", { rejectedAtOnceShare: 0.1, recovered: 32 }, { calls: 57 })),
    null,
    "the tool did work before failing",
  );
  assert.equal(
    fixProof(problem("error_group", { rejectedAtOnceShare: 1, recovered: 2 }, { calls: 21 })),
    null,
    "the next call rarely worked",
  );
});

test("a Hypothesis, or an issue listed to look at, has no proof even with the counts of one", () => {
  const proven = { rejectedAtOnceShare: 0.6, recovered: 12 };
  assert.equal(fixProof(problem("error_group", proven, { calls: 20 }))?.kind, "corrected_call");
  assert.equal(
    fixProof(problem("error_group", proven, { calls: 20, tier: "hypothesis" })),
    null,
    "its tier",
  );
  assert.equal(
    fixProof(problem("error_group", { ...proven, tier: "hypothesis" }, { calls: 20 })),
    null,
    "its tier, as a stored issue keeps it",
  );
  assert.equal(
    fixProof(problem("error_group", { ...proven, lookAt: true }, { calls: 20 })),
    null,
    "listed to look at",
  );
  const metrics = {
    driverKind: "tool_calls",
    driverTool: "search_logs",
    driverCalls: 5,
    driverHit: 96,
    driverRuns: 120,
    otherHit: 24,
    otherRuns: 780,
  };
  const stopped = { kind: "run_no_answer" as const, toolIds: [], calls: 400, metrics };
  assert.equal(causeProof(stopped)?.kind, "without_cause");
  assert.equal(causeProof({ ...stopped, tier: "hypothesis" as const }), null);
  assert.equal(causeProof({ ...stopped, metrics: { ...metrics, lookAt: true } }), null);
});

test("what nothing in the traces can show is never proven", () => {
  for (const kind of [
    "slow_call",
    "large_arguments",
    "call_circle",
    "search_run",
    "guessed_tool",
    "ended_on_failure",
    "retry_while_failing",
    "error_burst",
  ] as const) {
    assert.equal(fixProof(problem(kind, { duplicates: 3, resent: 4 })), null, kind);
  }
  assert.equal(fixProof(problem("repeated_call", { duplicates: 3 }))?.kind, "first_answer");
});

test("a fix named from a cause stands on the contrast's control; ended-without-an-answer keeps its Panel", () => {
  const metrics = {
    driverKind: "tool_calls",
    driverTool: "search_logs",
    driverCalls: 5,
    driverHit: 96,
    driverRuns: 120,
    otherHit: 24,
    otherRuns: 780,
  };
  const stopped = { kind: "run_no_answer" as const, toolIds: [], calls: 400, metrics };
  assert.equal(causeProof(stopped)?.kind, "without_cause");
  // The Panel of an existing kind reads `fixProof`, which says what it said: nothing.
  assert.equal(fixProof(stopped), null);
  // The new kinds read the same proof on the Panel and in Fixes.
  const cut = {
    kind: "answer_truncated" as const,
    toolIds: [],
    calls: 40,
    metrics: {
      causeKind: "model",
      causeValue: "small-model",
      causeHit: 30,
      causeRuns: 60,
      causeOtherHit: 2,
      causeOtherRuns: 400,
    },
  };
  assert.deepEqual(fixProof(cut), causeProof(cut));
  assert.equal(fixProof(cut)?.kind, "without_cause");
  // A control of under 20 units, or one where the issue is over a third as common, proves nothing.
  assert.equal(causeProof({ ...cut, metrics: { ...cut.metrics, causeOtherRuns: 19 } }), null);
  assert.equal(causeProof({ ...cut, metrics: { ...cut.metrics, causeOtherHit: 70 } }), null);
});

test("a model call whose decision is the same every time: the scope and the arguments, or the order in both halves", () => {
  const fixed = {
    fixedDecision: true,
    scopeRuns: 64,
    scopeFixedRuns: 60,
    hashedRuns: 60,
    sameArgsRuns: 58,
  };
  assert.deepEqual(fixProof(problem("fixed_call", fixed)), {
    kind: "fixed_decision",
    text: "In this project, 60 of 64 runs make this one call of t, and 58 of 60 send it the same arguments.",
  });
  assert.match(
    causeProof(problem("fixed_call", { ...fixed, scopeSegment: "router" }))!.text,
    /^In router, 60 of 64 runs/,
  );
  assert.equal(fixProof(problem("fixed_call", { ...fixed, fixedDecision: false })), null);
  assert.equal(fixProof(problem("fixed_call", { ...fixed, scopeFixedRuns: 19 })), null);
  const chained = {
    firstCalls: 40,
    chainedCalls: 39,
    chainedShare: 0.975,
    firstHalfShare: 1,
    secondHalfShare: 0.95,
  };
  const pair = { toolIds: ["a", "b"] };
  assert.deepEqual(fixProof(problem("chained_calls", chained, pair)), {
    kind: "fixed_decision",
    text: "After a worked, the next call was b in 39 of 40 calls, with one model call between them: 100% in the first half of the window, 95% in the second.",
  });
  assert.equal(
    fixProof(problem("chained_calls", { ...chained, secondHalfShare: 0.9 }, pair)),
    null,
  );
  assert.equal(fixProof(problem("chained_calls", { ...chained, firstCalls: 19 }, pair)), null);
  assert.equal(fixProof(problem("chained_calls", chained)), null, "no second tool");
});

test("the same task on the other model: enough runs, a fifth cheaper, and every range within its margin", () => {
  const routed = {
    model: "large",
    cheaperModel: "light",
    modelRuns: 240,
    cheaperRuns: 310,
    costPerRun: 0.042,
    cheaperCostPerRun: 0.011,
    savingShare: 0.74,
    failedRuns: 3,
    cheaperFailedRuns: 2,
    noAnswerRuns: 2,
    cheaperNoAnswerRuns: 1,
    toolErrorsPerRun: 0.1,
    cheaperToolErrorsPerRun: 0.1,
    stepsPerRun: 3.3,
    cheaperStepsPerRun: 3.2,
    failedUpper: 0.012,
    noAnswerUpper: 0.009,
    toolErrorsUpper: 0.04,
    stepsUpper: 0.05,
  };
  const none = { toolIds: [] };
  assert.equal(fixProof(problem("costlier_model", routed, none))?.kind, "same_task_other_model");
  assert.match(
    fixProof(problem("costlier_model", routed, none))!.text,
    /^The same task ran 310 times on light at \$0\.011 a run, against \$0\.042: 2 failed and 1 ended without an answer \(large: 3 and 2 of 240\)/,
  );
  for (const over of [
    { cheaperRuns: 19 },
    { modelRuns: 19 },
    { savingShare: 0.19 },
    { failedUpper: 0.051 },
    { noAnswerUpper: 0.051 },
    { toolErrorsUpper: 0.11 },
    // A tenth of 3.3 model calls a run, at most.
    { stepsUpper: 0.34 },
  ])
    assert.equal(fixProof(problem("costlier_model", { ...routed, ...over }, none)), null);
  assert.ok(fixProof(problem("costlier_model", { ...routed, stepsUpper: 0.32 }, none)));
});

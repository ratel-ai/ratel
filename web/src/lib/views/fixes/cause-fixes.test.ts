import assert from "node:assert/strict";
import { test } from "node:test";
import { storedCause } from "@/lib/readings/trace-problems/causes";
import type { Problem, ProblemKind, ProblemMetric } from "@/lib/readings/trace-problems/types";
import { buildFixes } from "./build";
import { causeFix } from "./cause-fixes";
import { codeFreeFix } from "./code-free";
import type { SessionIssueInput } from "./session-issues";
import { CRAFTS, fixesInput } from "./test-fixtures";

const DAY = 86_400_000;
const AT = Date.UTC(2026, 11, 1, 12);

let seq = 0;
function issue(
  kind: ProblemKind,
  toolIds: string[],
  metrics: Record<string, ProblemMetric>,
): SessionIssueInput {
  seq += 1;
  return {
    id: `00000000-0000-4000-9000-${String(seq).padStart(12, "0")}`,
    kind,
    subjectKey: toolIds[0] ?? "run",
    toolIds,
    severity: "high",
    occurrences: 40,
    calls: 40,
    sessions: 30,
    toolMs: 120_000,
    argsBytes: 0,
    costUsd: 4,
    metrics,
    windowDays: 14,
    firstSeenAt: AT - 9 * DAY,
    lastSeenAt: AT - DAY,
  };
}

const HIDDEN = issue("hidden_error", ["fetch_page"], {
  tier: "supported",
  hiddenRate: 0.2,
  hiddenCalls: 50,
  retried: 2,
  markedFailures: 30,
  markedRetried: 21,
  projectMarkedFailures: 80,
  projectMarkedRetried: 40,
});
const CUT = issue("answer_truncated", [], {
  truncatedCalls: 40,
  tier: "supported",
  causeKind: "model",
  causeValue: "small-model",
  causeHit: 30,
  causeRuns: 60,
  causeOtherHit: 2,
  causeOtherRuns: 400,
});
const GROWTH = issue("context_growth", [], {
  tier: "supported",
  causeKind: "tool",
  causeTool: "read_file",
  causeHit: 25,
  causeRuns: 40,
  causeOtherHit: 3,
  causeOtherRuns: 200,
});
const STOPPED = issue("run_no_answer", [], {
  runs: 900,
  noAnswerRuns: 120,
  limitMs: 300_000,
  atLimit: 90,
  driverKind: "tool_calls",
  driverTool: "search_logs",
  driverCalls: 5,
  driverHit: 96,
  driverRuns: 120,
  otherHit: 24,
  otherRuns: 780,
});

test("cause fixes: each new cause names one change, with its size, its undo and the number that should drop", () => {
  const hidden = causeFix(HIDDEN);
  assert.equal(hidden?.kind, "fail-clearly");
  assert.match(hidden!.suggestion.what, /fetch_page/);
  const cut = causeFix(CUT);
  assert.equal(cut?.kind, "limit");
  assert.match(cut!.suggestion.what, /output token limit for small-model/);
  const growth = causeFix(GROWTH);
  assert.equal(growth?.kind, "limit");
  assert.match(growth!.suggestion.what, /what read_file returns/);
  const stopped = causeFix(STOPPED);
  assert.equal(stopped?.kind, "limit");
  assert.match(stopped!.suggestion.steps[0]!, /at 4 tool calls in a run that calls search_logs/);
  // A longer time limit is no step of the fix: no run passes the limit, so no trace shows it.
  assert.ok(stopped!.suggestion.steps.every((step) => !/raise/i.test(step)));
  assert.match(stopped!.suggestion.unproven![0]!, /Raising the time limit: no run passes 5 min/);
  for (const fix of [hidden, cut, growth, stopped]) {
    assert.ok(fix!.suggestion.size, "a small change");
    assert.ok(fix!.suggestion.undo, "with its undo");
    assert.ok(fix!.suggestion.watch.length > 0);
    assert.ok(fix!.suggestion.steps.length <= 3);
  }
  // The same through the code-free path that proven fixes reads.
  assert.deepEqual(codeFreeFix(CUT, null), cut);
});

test("cause fixes: no fix without a cause shown, at Hypothesis, or for a cause that names no place to change", () => {
  const { causeKind: _, ...noCause } = CUT.metrics;
  assert.equal(causeFix({ ...CUT, metrics: noCause }), null);
  assert.equal(causeFix({ ...CUT, metrics: { ...CUT.metrics, tier: "hypothesis" } }), null);
  const { tier: __, ...stored } = HIDDEN.metrics;
  assert.equal(causeFix({ ...HIDDEN, metrics: stored }), null, "a row stored before the tier");
  assert.equal(causeFix({ ...CUT, metrics: { ...CUT.metrics, causeKind: "release" } }), null);
  assert.equal(causeFix({ ...GROWTH, metrics: { ...GROWTH.metrics, causeKind: "calls" } }), null);
  assert.equal(causeFix({ ...STOPPED, metrics: { ...STOPPED.metrics, atLimit: 0 } }), null);
  const { driverKind: ___, ...noDriver } = STOPPED.metrics;
  assert.equal(causeFix({ ...STOPPED, metrics: noDriver }), null);
  // An existing kind names nothing here.
  assert.equal(causeFix(issue("error_group", ["fetch_page"], { tier: "supported" })), null);
});

test("cause fixes: listed with proven fixes only", () => {
  const issues = [HIDDEN, CUT, GROWTH, STOPPED];
  const kinds = (provenOnly: boolean) =>
    buildFixes(fixesInput({ sessionIssues: issues, provenOnly }))
      .open.filter((fix) => fix.source === "session")
      .map((fix) => fix.kind)
      .sort();
  assert.deepEqual(kinds(false), []);
  assert.deepEqual(kinds(true), ["fail-clearly", "limit", "limit", "limit"]);
});

test("stored cause: the new kinds keep their cause and tier; the existing kinds store nothing more", () => {
  const cause = {
    kind: "model" as const,
    toolId: null,
    calls: null,
    value: "small-model",
    with: { hit: 30, runs: 60 },
    without: { hit: 2, runs: 400 },
  };
  const problem = (kind: Problem["kind"], tier?: Problem["tier"]) => ({
    kind,
    cause: { cause, ruledOut: [] },
    ...(tier ? { tier } : {}),
  });
  assert.deepEqual(storedCause(problem("answer_truncated", "supported")), {
    tier: "supported",
    causeKind: "model",
    causeValue: "small-model",
    causeHit: 30,
    causeRuns: 60,
    causeOtherHit: 2,
    causeOtherRuns: 400,
  });
  assert.deepEqual(storedCause({ kind: "hidden_error", tier: "supported" }), { tier: "supported" });
  assert.deepEqual(storedCause(problem("error_group", "supported")), {});
  assert.deepEqual(storedCause(problem("answer_truncated")), {}, "read without its evidence");
});

test("cause fixes: a fix carries its proof, and without one the issue has no fix", () => {
  assert.equal(
    causeFix(CUT)!.suggestion.proof,
    "Without the model small-model: 0.5% of 400 answers are cut, against 50% of 60 with it.",
  );
  assert.match(
    causeFix(GROWTH)!.suggestion.proof!,
    /^Without a call of read_file: 1\.5% of 200 runs/,
  );
  assert.match(
    causeFix(STOPPED)!.suggestion.proof!,
    /^Without a call of search_logs, with 5 tool calls or more: 3\.1% of 780 runs end without an answer/,
  );
  assert.equal(
    causeFix(HIDDEN)!.suggestion.proof,
    "When fetch_page reports a failure as an error, the agent calls it again at once 21 of 30 times; after an error hidden in an ok result, 2 of 50.",
  );
  // Too small a control, or a control where the issue is nearly as common: no fix.
  assert.equal(causeFix({ ...CUT, metrics: { ...CUT.metrics, causeOtherRuns: 12 } }), null);
  assert.equal(causeFix({ ...CUT, metrics: { ...CUT.metrics, causeOtherHit: 120 } }), null);
  const { otherRuns: _, ...noControl } = STOPPED.metrics;
  assert.equal(causeFix({ ...STOPPED, metrics: noControl }), null);
  // The tool marks too few failures: the project's own stand in; with none, no fix.
  const few = { ...HIDDEN.metrics, markedFailures: 3, markedRetried: 3 };
  assert.match(
    causeFix({ ...HIDDEN, metrics: few })!.suggestion.proof!,
    /^When a tool of this project reports a failure as an error, the agent calls it again at once 40 of 80 times/,
  );
  assert.equal(
    causeFix({ ...HIDDEN, metrics: { ...few, projectMarkedFailures: 4 } }),
    null,
    "no marked failure to compare with",
  );
  // Marked failures are not acted on more than hidden ones: marking would change nothing the traces show.
  assert.equal(causeFix({ ...HIDDEN, metrics: { ...HIDDEN.metrics, retried: 40 } }), null);
});

/** "Ended without an answer" where time is the cause: the stored row keeps it beside the driver. */
const TIMED = issue("run_no_answer", [], {
  ...STOPPED.metrics,
  tier: "supported",
  causeKind: "tool_time",
  causeCalls: 25_000,
  causeHit: 100,
  causeRuns: 125,
  causeOtherHit: 20,
  causeOtherRuns: 775,
  causeToolTimeShare: 0.82,
  causeTimeTool: "match_records",
  causeTimeToolShare: 0.61,
  causeTimeTool2: "save_file",
  causeTimeTool2Share: 0.2,
});

test("cause fixes: a run cut by time gets a budget of tool time, the tools it goes to, and the control as proof", () => {
  const fix = causeFix(TIMED)!;
  assert.equal(fix.kind, "limit");
  assert.equal(
    fix.suggestion.what,
    "Keep the tool time of a run under 25 s, so it ends before its time limit of 5 min.",
  );
  assert.deepEqual(fix.suggestion.steps, [
    "Start with match_records: it takes 61% of the tool time in the runs that stop, and save_file takes 20%.",
    "Give a run a budget of 25 s of tool time. When it is used, have the agent answer with what it has.",
    "Or stop the agent at 4 tool calls in a run that calls search_logs: under that, 3.1% of 780 runs end without an answer.",
  ]);
  assert.equal(
    fix.suggestion.proof,
    "Without 25 s or more of tool time: 2.6% of 775 runs end without an answer, against 80% of 125 with it.",
  );
  assert.equal(fix.suggestion.undo, "Remove the budget.");
  // What no trace shows is said apart, never as a step.
  assert.equal(fix.suggestion.unproven!.length, 4);
  assert.match(
    fix.suggestion.unproven![2]!,
    /^Making match_records faster: the traces show how long/,
  );
  assert.ok(fix.suggestion.steps.every((step) => !/raise|background|faster/i.test(step)));
});

test("cause fixes: no time fix where the time is a wait, where the control does not hold, or without a tier; a cap is a step only with its own control", () => {
  const with_ = (metrics: Record<string, ProblemMetric>) =>
    causeFix({ ...TIMED, metrics: { ...TIMED.metrics, ...metrics } });
  // The time goes to a tool that waits for a person or a sub-agent: no tool of the project is slow.
  assert.equal(with_({ causeTimeToolWaits: true }), null);
  // Runs under the budget end without an answer nearly as often: the fixed state is not in the traces.
  assert.equal(with_({ causeOtherHit: 300 }), null);
  assert.equal(with_({ tier: "hypothesis" }), null);
  const { causeTimeTool: _tool, ...noTool } = TIMED.metrics;
  assert.equal(causeFix({ ...TIMED, metrics: noTool }), null);
  assert.equal(with_({ atLimit: 0 }), null);
  // The driver's own control does not hold: the cap is not a step, the budget still is.
  const weak = with_({ otherHit: 400 })!;
  assert.equal(weak.suggestion.steps.length, 2);
  // A second tool that waits is not named as a place to start.
  assert.match(
    with_({ causeTimeTool2Waits: true })!.suggestion.steps[0]!,
    /^Start with match_records: it takes 61% of the tool time in the runs that stop\.$/,
  );
});

test('stored cause: "Ended without an answer" keeps a cause only where time is the cause, with where the time goes', () => {
  const tally = { with: { hit: 100, runs: 125 }, without: { hit: 20, runs: 775 } };
  const time = { kind: "tool_time" as const, toolId: null, calls: 25_000, value: null, ...tally };
  const driver = { kind: "calls" as const, toolId: null, calls: 5, value: null, ...tally };
  const facts = { causeTimeTool: "match_records", causeTimeToolShare: 0.61 };
  assert.deepEqual(
    storedCause({
      kind: "run_no_answer",
      tier: "supported",
      cause: { cause: time, ruledOut: [], facts },
    }),
    {
      ...facts,
      tier: "supported",
      causeKind: "tool_time",
      causeCalls: 25_000,
      causeHit: 100,
      causeRuns: 125,
      causeOtherHit: 20,
      causeOtherRuns: 775,
    },
  );
  // Its driver is in its own facts already: the row reads as before.
  assert.deepEqual(
    storedCause({
      kind: "run_no_answer",
      tier: "supported",
      cause: { cause: driver, ruledOut: [] },
    }),
    {},
  );
  assert.deepEqual(storedCause({ kind: "run_no_answer", tier: "supported" }), {});
});

const FIXED = issue("fixed_call", ["lookup_order"], {
  tier: "supported",
  runs: 400,
  fixedRuns: 120,
  fixedRunShare: 0.3,
  oneCallRuns: 122,
  oneCallShare: 0.98,
  toolRuns: 125,
  hashedRuns: 118,
  sameArgsRuns: 116,
  sameArgs: true,
  scopeSegment: "router",
  scopeRuns: 124,
  scopeFixedRuns: 118,
  fixedDecision: true,
  stepTokens: 1_800,
  stepTokensTotal: 216_000,
  stepMs: 2_100,
});
const CHAINED = issue("chained_calls", ["find_task", "assign_task"], {
  tier: "supported",
  firstCalls: 200,
  chainedCalls: 196,
  chainedShare: 0.98,
  firstHalfShare: 0.97,
  secondHalfShare: 0.99,
  runs: 900,
  chainedRuns: 190,
  chainedRunShare: 0.2111,
  secondHashed: 196,
  secondSameArgs: 3,
  secondFixedArgs: false,
  stepTokens: 2_400,
  stepTokensTotal: 470_400,
});

test("cause fixes: a model call that decides nothing is a call the code makes, with the scope and the arguments as proof", () => {
  const fix = causeFix(FIXED)!;
  assert.equal(fix.kind, "direct");
  assert.equal(
    fix.suggestion.what,
    "In router, call lookup_order from your code when a run starts, without the model call before it.",
  );
  assert.equal(
    fix.suggestion.proof,
    "In router, 118 of 124 runs make this one call of lookup_order, and 116 of 118 send it the same arguments.",
  );
  assert.match(fix.suggestion.watch, /120 of 400 over the last 14 days; .* 1,800 tokens and 2 s/);
  assert.ok(fix.suggestion.undo);
  // What the traces do not show is said apart: the agent's other runs, and the model call's own text.
  assert.equal(fix.suggestion.unproven?.length, 2);
  assert.match(fix.suggestion.unproven![0]!, /the other 6 runs of router/);
  // The whole project, with no other run: one line left.
  const { scopeSegment: _, ...whole } = FIXED.metrics;
  const all = causeFix({ ...FIXED, metrics: { ...whole, scopeRuns: 118 } })!;
  assert.match(all.suggestion.what, /^Call lookup_order from your code/);
  assert.match(all.suggestion.proof!, /^In this project, 118 of 118 runs/);
  assert.equal(all.suggestion.unproven?.length, 1);
});

test("cause fixes: no direct call where the model still chooses the runs or the arguments, or at Hypothesis", () => {
  const without = (metrics: Record<string, ProblemMetric>) =>
    causeFix({ ...FIXED, metrics: { ...FIXED.metrics, ...metrics } });
  assert.equal(without({ fixedDecision: false }), null);
  assert.equal(without({ tier: "hypothesis" }), null);
  // Too few runs in the scope to stand on.
  assert.equal(without({ scopeFixedRuns: 12 }), null);
  const { tier: _, ...stored } = FIXED.metrics;
  assert.equal(causeFix({ ...FIXED, metrics: stored }), null);
});

test("cause fixes: two chained calls are one tool, with the order as proof and the data flow said as not shown", () => {
  const fix = causeFix(CHAINED)!;
  assert.equal(fix.kind, "combine");
  assert.equal(
    fix.suggestion.what,
    "Add one tool that runs find_task and then assign_task, so the model call between them is not needed.",
  );
  assert.equal(
    fix.suggestion.proof,
    "After find_task worked, the next call was assign_task in 196 of 200 calls, with one model call between them: 97% in the first half of the window, 99% in the second.",
  );
  assert.match(
    fix.suggestion.watch,
    /196 in 30 sessions over the last 14 days; each takes 2,400 tokens/,
  );
  assert.match(fix.suggestion.unproven![0]!, /assign_task's input comes from find_task's result/);
  assert.ok(fix.suggestion.steps.length <= 3);
  // The second call's arguments never change: nothing the model writes is needed, and the proof says so.
  const fixedArgs = causeFix({
    ...CHAINED,
    metrics: { ...CHAINED.metrics, secondSameArgs: 190, secondFixedArgs: true },
  })!;
  assert.match(
    fixedArgs.suggestion.proof!,
    /assign_task was sent the same arguments 190 of 196 times\.$/,
  );
  assert.equal(fixedArgs.suggestion.unproven?.length, 1);
  assert.match(fixedArgs.suggestion.steps[0]!, /takes find_task's input alone/);
  // The habit must hold: overall, and in each half.
  const without = (metrics: Record<string, ProblemMetric>) =>
    causeFix({ ...CHAINED, metrics: { ...CHAINED.metrics, ...metrics } });
  assert.equal(without({ chainedShare: 0.9 }), null);
  assert.equal(without({ secondHalfShare: 0.8 }), null);
  assert.equal(without({ firstCalls: 12 }), null);
  assert.equal(without({ tier: "hypothesis" }), null);
});

test("cause fixes: a drafted merge of two tools is offered only with a chained issue of the same pair, and is that issue's fix", () => {
  const merge = CRAFTS.find((draft) => draft.kind === "merge_tools")!;
  assert.deepEqual(merge.toolIds, ["find_task", "assign_task"]);
  const open = (sessionIssues: SessionIssueInput[], provenOnly = true) =>
    buildFixes(fixesInput({ drafts: [merge], rewrites: [], issues: [], sessionIssues, provenOnly }))
      .open;
  // No issue, or one that does not hold: the merge is not offered.
  assert.deepEqual(open([]), []);
  assert.deepEqual(open([{ ...CHAINED, metrics: { ...CHAINED.metrics, chainedShare: 0.8 } }]), []);
  // Another pair: its own fix, and the merge still not offered.
  const other = {
    ...CHAINED,
    toolIds: ["find_task", "close_task"],
    subjectKey: "find_task>close_task",
  };
  assert.deepEqual(
    open([other]).map((fix) => [fix.source, fix.kind]),
    [["session", "combine"]],
  );
  // The same pair, in either order: one fix, the draft, with the issue on it.
  for (const toolIds of [CHAINED.toolIds, [...CHAINED.toolIds].reverse()]) {
    const fixes = open([{ ...CHAINED, toolIds }]);
    assert.equal(fixes.length, 1);
    assert.equal(fixes[0]!.kind, "merge");
    assert.ok(fixes[0]!.aliases.includes(`session:${CHAINED.id}`));
  }
  // Without proven fixes, nothing changes: the draft is listed, and the issue names no fix.
  assert.deepEqual(
    open([CHAINED], false).map((fix) => fix.kind),
    ["merge"],
  );
  assert.deepEqual(open([CHAINED], false)[0]!.aliases.includes(`session:${CHAINED.id}`), false);
});

test("stored cause: a fixed call and two chained calls keep their tier", () => {
  assert.deepEqual(storedCause({ kind: "fixed_call", tier: "hypothesis" }), { tier: "hypothesis" });
  assert.deepEqual(storedCause({ kind: "chained_calls", tier: "supported" }), {
    tier: "supported",
  });
});

const ROUTED = issue("costlier_model", [], {
  tier: "supported",
  task: "0123456789abcdef",
  taskTools: "find_task, assign_task",
  taskRuns: 560,
  mixedRuns: 4,
  model: "large-model",
  cheaperModel: "light-model",
  modelRuns: 240,
  cheaperRuns: 310,
  costPerRun: 0.042,
  cheaperCostPerRun: 0.011,
  savingShare: 0.7381,
  savingUsd: 7.44,
  failedRuns: 3,
  cheaperFailedRuns: 2,
  noAnswerRuns: 2,
  cheaperNoAnswerRuns: 1,
  toolErrorsPerRun: 0.1,
  cheaperToolErrorsPerRun: 0.1,
  stepsPerRun: 3.3,
  cheaperStepsPerRun: 3.2,
  firstInputTokens: 2_100,
  cheaperFirstInputTokens: 2_050,
  failedUpper: 0.012,
  noAnswerUpper: 0.009,
  toolErrorsUpper: 0.04,
  stepsUpper: 0.05,
  modelShare: 0.4,
  modelShareWithout: 0.1,
});

test("cause fixes: a task whose runs end no worse on a cheaper model gets that model, with the other model's runs as proof", () => {
  const fix = causeFix(ROUTED)!;
  assert.equal(fix.kind, "model");
  assert.equal(
    fix.suggestion.what,
    "Run the task that calls find_task, assign_task on light-model instead of large-model.",
  );
  assert.equal(
    fix.suggestion.proof,
    "The same task ran 310 times on light-model at $0.011 a run, against $0.042: 2 failed and 1 ended without an answer (large-model: 3 and 2 of 240), with 0.1 tool errors and 3.2 model calls a run (0.1 and 3.3).",
  );
  assert.match(
    fix.suggestion.watch,
    /240 over the last 14 days, at \$0\.042 a run; on light-model, \$0\.011\.$/,
  );
  assert.deepEqual(
    [fix.suggestion.size, fix.suggestion.undo],
    ["parameter", "Set large-model for the task again."],
  );
  // What no trace shows is said apart: how good the answers are, and what was asked.
  assert.equal(fix.suggestion.unproven?.length, 2);
  assert.match(fix.suggestion.unproven![0]!, /^How good the answers are/);
  // A task with no tools of its own is "one task".
  const { taskTools: _, ...bare } = ROUTED.metrics;
  assert.match(
    causeFix({ ...ROUTED, metrics: bare })!.suggestion.what,
    /^Run one task on light-model/,
  );
});

test("cause fixes: no model change without the proof: too few runs, too small a saving, or a range over its margin", () => {
  const without = (metrics: Record<string, ProblemMetric>) =>
    causeFix({ ...ROUTED, metrics: { ...ROUTED.metrics, ...metrics } });
  assert.equal(without({ cheaperRuns: 12 }), null);
  assert.equal(without({ savingShare: 0.1 }), null);
  assert.equal(without({ failedUpper: 0.08 }), null);
  assert.equal(without({ noAnswerUpper: 0.06 }), null);
  assert.equal(without({ toolErrorsUpper: 0.2 }), null);
  assert.equal(without({ stepsUpper: 0.5 }), null);
  assert.equal(without({ tier: "hypothesis" }), null);
  // A row that does not carry the ranges proves nothing.
  const { stepsUpper: _, ...stored } = ROUTED.metrics;
  assert.equal(causeFix({ ...ROUTED, metrics: stored }), null);
});

test("cause fixes: two tasks on a costlier model are two fixes, listed with proven fixes only", () => {
  const one = { ...ROUTED, subjectKey: "task-one|large-model" };
  const two = {
    ...issue("costlier_model", [], ROUTED.metrics),
    subjectKey: "task-two|large-model",
  };
  const kinds = (provenOnly: boolean) =>
    buildFixes(
      fixesInput({ drafts: [], rewrites: [], issues: [], sessionIssues: [one, two], provenOnly }),
    ).open.map((fix) => fix.kind);
  assert.deepEqual(kinds(true), ["model", "model"]);
  assert.deepEqual(kinds(false), []);
  assert.deepEqual(storedCause({ kind: "costlier_model", tier: "supported" }), {
    tier: "supported",
  });
});

test("cause fixes: a call sent again with the same arguments after it returned gets its earlier result, on Fixes too", () => {
  const repeated = issue("repeated_call", ["match_record"], {
    tier: "supported",
    duplicates: 125,
    sameArgsAfterAnswer: 125,
    laterRunRepeats: 3,
    repeatedMs: 240_000,
  });
  const fix = causeFix(repeated);
  assert.equal(fix?.kind, "enrich");
  assert.equal(
    fix!.suggestion.what,
    "Return the earlier result of match_record, or say in its result that the agent already has it.",
  );
  const open = buildFixes(fixesInput({ sessionIssues: [repeated], provenOnly: true })).open;
  assert.ok(open.some((one) => one.id === `session:${repeated.id}`));
  // The same tool called again with other arguments is no waste.
  assert.equal(
    causeFix({ ...repeated, metrics: { ...repeated.metrics, sameArgsAfterAnswer: 0 } }),
    null,
  );
});

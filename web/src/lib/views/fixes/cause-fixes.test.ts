import assert from "node:assert/strict";
import { test } from "node:test";
import { storedCause } from "@/lib/readings/trace-problems/causes";
import type { Problem, ProblemKind, ProblemMetric } from "@/lib/readings/trace-problems/types";
import { buildFixes } from "./build";
import { causeFix } from "./cause-fixes";
import { codeFreeFix } from "./code-free";
import type { SessionIssueInput } from "./session-issues";
import { fixesInput } from "./test-fixtures";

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

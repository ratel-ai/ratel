import assert from "node:assert/strict";
import { test } from "node:test";
import {
  askedForTool,
  endingsReadOf,
  MIN_TOKEN_RUNS,
  type RunModelCall,
  runEndedOnPendingTool,
  runEndedWithoutAnswer,
  runEnding,
} from "./cut-off";

/**
 * How a run is read as ended without an answer, the one reading Session issues
 * and task completion share: by finish reason where the project reports one,
 * else by output tokens where most runs report them.
 */

const call = (at: number, over: Partial<RunModelCall> = {}): RunModelCall => ({
  at,
  finishReason: null,
  outputTokens: null,
  failed: false,
  ...over,
});

/** A run that asked for tools, then answered. */
const answered = [
  call(0, { finishReason: "tool-calls", outputTokens: 40 }),
  call(9, { finishReason: "stop", outputTokens: 80 }),
];
/** The same run, with its last model call reporting nothing: cut off. */
const cutOff = [call(0, { finishReason: "tool-calls", outputTokens: 40 }), call(9)];

test("by finish reason: a last call that reports nothing after one that did was cut off", () => {
  assert.equal(endingsReadOf([answered, cutOff]), "finish_reason");
  assert.equal(runEndedWithoutAnswer(cutOff, "finish_reason"), true);
  assert.equal(runEndedWithoutAnswer(answered, "finish_reason"), false);
});

test("a finish reason that names the abort is enough alone, and the order is the calls' time", () => {
  assert.equal(
    runEndedWithoutAnswer([call(0, { finishReason: "aborted" })], "finish_reason"),
    true,
  );
  // Given last first: still read in time order, so the run answered.
  assert.equal(runEndedWithoutAnswer([...answered].reverse(), "finish_reason"), false);
});

test("a failed last call is a failure, not a run without an answer", () => {
  const failed = [cutOff[0]!, call(9, { failed: true })];
  assert.equal(runEndedWithoutAnswer(failed, "finish_reason"), false);
  assert.equal(runEndedWithoutAnswer([call(0, { failed: true })], "tokens"), false);
});

/** Runs of one model call each, with no finish reason: `silent` of them return no output tokens. */
const tokenRuns = (total: number, silent: number, unreported = 0): RunModelCall[][] =>
  Array.from({ length: total }, (_, i) => [
    call(0, {
      outputTokens: i < silent ? 0 : i < silent + unreported ? null : 120,
    }),
  ]);

test("without finish reasons: a last call with no output tokens ended without an answer, where most runs report them", () => {
  const runs = tokenRuns(100, 5);
  assert.equal(endingsReadOf(runs), "tokens");
  assert.equal(runEndedWithoutAnswer(runs[0]!, "tokens"), true);
  assert.equal(runEndedWithoutAnswer(runs[50]!, "tokens"), false);
});

test("without finish reasons, too few runs reporting tokens, or too few runs: nothing is read", () => {
  // A quarter of the runs report no usage at all: no tokens proves nothing there.
  assert.equal(endingsReadOf(tokenRuns(100, 5, 25)), null);
  assert.equal(endingsReadOf(tokenRuns(MIN_TOKEN_RUNS - 1, 1)), null);
  assert.equal(endingsReadOf([]), null);
});

// ---- Answers cut at the output limit --------------------------------------

test("a run whose last model call stopped at the output limit ended on a cut answer, in any provider's words", () => {
  for (const reason of ["length", "max_tokens", "MAX_TOKENS", "max_output_tokens", "model_length"])
    assert.equal(
      runEnding(
        [cutOff[0]!, call(9, { finishReason: reason, outputTokens: 4096 })],
        "finish_reason",
      ),
      "answer_cut",
      reason,
    );
  // The same limit on an earlier call the agent went on from: the run answered.
  assert.equal(
    runEnding(
      [call(0, { finishReason: "length", outputTokens: 4096 }), answered[1]!],
      "finish_reason",
    ),
    null,
  );
});

test("a run's ending: aborted is no_answer, a clean or failed end is nothing", () => {
  assert.equal(runEnding(cutOff, "finish_reason"), "no_answer");
  assert.equal(runEnding(answered, "finish_reason"), null);
  assert.equal(
    runEnding([call(0, { finishReason: "length", failed: true })], "finish_reason"),
    null,
  );
  // Read by tokens, a call with no output tokens is still no_answer.
  assert.equal(runEnding([call(0, { outputTokens: 0 })], "tokens"), "no_answer");
});

test("a last model call that asked for a tool reads so in every SDK's words", () => {
  for (const reason of [
    "tool_call",
    "tool_calls",
    "tool-calls",
    "function_call",
    "tool_use",
    " TOOL_CALLS ",
  ]) {
    assert.equal(askedForTool({ finishReason: reason }), true, reason);
    assert.equal(
      runEndedOnPendingTool(
        [call(0, { finishReason: "stop" }), call(9_000, { finishReason: reason })],
        [5_000],
      ),
      true,
      reason,
    );
  }
  for (const reason of ["stop", "length", "end_turn", "", null])
    assert.equal(askedForTool({ finishReason: reason }), false, String(reason));
});

test("a run whose asked-for tool started is not pending; a failed last call and no model call are never read", () => {
  const asked = [call(0, { finishReason: "stop" }), call(9_000, { finishReason: "tool_calls" })];
  assert.equal(runEndedOnPendingTool(asked, [12_000]), false);
  assert.equal(runEndedOnPendingTool(asked, [9_000]), false);
  assert.equal(runEndedOnPendingTool(asked, []), true);
  // The order is the calls' time, not the list's.
  assert.equal(runEndedOnPendingTool([...asked].reverse(), [3_000]), true);
  assert.equal(
    runEndedOnPendingTool([call(9_000, { finishReason: "tool_calls", failed: true })], []),
    false,
  );
  assert.equal(runEndedOnPendingTool([], []), false);
  // Usage records written together at the run's end: one of them holds the answer.
  assert.equal(
    runEndedOnPendingTool(
      [call(9_000, { finishReason: "stop" }), call(9_010, { finishReason: "tool_calls" })],
      [],
    ),
    false,
  );
  // A run that answered after its tools is not pending.
  assert.equal(runEndedOnPendingTool(answered, [5]), false);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ReasonedModelCall,
  reportsReasoning,
  runEndedEmpty,
  stoppedByItself,
} from "@/lib/readings/trace-signals/signals/cut-off";

/** The empty-answer rule (`runEndedEmpty` in `cut-off.ts`): a run that stopped by itself with nothing visible to say. */

const call = (
  at: number,
  finishReason: string | null,
  outputTokens: number | null,
  reasoningTokens: number | null = null,
  failed = false,
): ReasonedModelCall => ({ at, finishReason, outputTokens, reasoningTokens, failed });

const ASKED = call(0, "tool_calls", 30);

test("stop with 0 output tokens is an empty answer", () => {
  assert.equal(runEndedEmpty([ASKED, call(1, "stop", 0)]), true);
});

test("stop with every output token spent on reasoning is an empty answer", () => {
  assert.equal(runEndedEmpty([ASKED, call(1, "stop", 400, 400)]), true);
});

test("stop with visible output is not read", () => {
  assert.equal(runEndedEmpty([ASKED, call(1, "stop", 450, 400)]), false);
  assert.equal(runEndedEmpty([call(1, "stop", 120)]), false);
  // More reasoning than output: the provider counts the two apart, so the output is text.
  assert.equal(runEndedEmpty([call(1, "stop", 50, 200)]), false);
});

test("the stop spellings of each provider are read, and other finish reasons are not", () => {
  for (const reason of ["stop", "STOP", "end_turn", "stop_sequence"])
    assert.equal(stoppedByItself({ finishReason: reason }), true, reason);
  for (const reason of ["tool_calls", "length", "max_tokens", "aborted", null])
    assert.equal(stoppedByItself({ finishReason: reason }), false, String(reason));
  assert.equal(runEndedEmpty([call(1, "length", 0)]), false);
  assert.equal(runEndedEmpty([call(1, "tool_calls", 0)]), false);
});

test("an SDK that reports no usage never gives an empty answer", () => {
  assert.equal(runEndedEmpty([call(1, "stop", null)]), false);
  assert.equal(runEndedEmpty([call(1, "stop", null, 0)]), false);
});

test("the reasoning case is read only where the run's calls report reasoning tokens", () => {
  assert.equal(reportsReasoning([call(1, "stop", 400)]), false);
  assert.equal(reportsReasoning([call(1, "stop", 400, 0)]), true);
  assert.equal(runEndedEmpty([call(1, "stop", 400)]), false);
});

test("only the last call counts; a failed last call is a failure of its own", () => {
  assert.equal(runEndedEmpty([call(0, "stop", 0), call(1, "stop", 80)]), false);
  assert.equal(runEndedEmpty([call(1, "stop", 0, null, true)]), false);
  assert.equal(runEndedEmpty([]), false);
});

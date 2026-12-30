import assert from "node:assert/strict";
import { test } from "node:test";
import { readEndings } from "@/lib/readings/trace-signals/outcomes/endings";
import { emptyAnswer } from "@/lib/readings/trace-signals/outcomes/endings/empty-answer";
import type { EndingContext } from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { RunEndings } from "@/lib/readings/trace-signals/outcomes/run-queries";

/** `empty_answer`: a turn whose run stopped by itself with no visible answer. */

const run = (
  outputTokens: number | null,
  reasoningTokens: number | null = null,
  failed = false,
): RunEndings => ({
  failed,
  calls: [
    { at: 0, finishReason: "tool_calls", outputTokens: 20, failed: false, reasoningTokens },
    { at: 1, finishReason: "stop", outputTokens, failed: false, reasoningTokens },
  ],
});

const context: EndingContext = {
  projectId: "p-1",
  endingsRead: "finish_reason",
  runs: new Map([
    ["r-empty", run(0)],
    ["r-reasoned", run(300, 300)],
    ["r-answered", run(300, 100)],
    ["r-no-usage", run(null)],
    ["r-failed", run(0, null, true)],
  ]),
};

const turns = [...context.runs.keys(), null].map((runId, i) => ({
  turnId: `t-${runId ?? i}`,
  sessionId: "s-1",
  runId,
}));

test("turns whose run gave no visible answer are empty_answer; an answer, no usage or an error is not", async () => {
  const read = await emptyAnswer.read(turns, context);
  assert.deepEqual([...read.keys()].sort(), ["t-r-empty", "t-r-reasoned"]);
});

test("in the reader list, an empty answer stays empty_answer, not no_answer or answer_cut", async () => {
  const read = await readEndings(turns, context);
  assert.equal(read.byTurn.get("t-r-empty"), "empty_answer");
  assert.equal(read.byTurn.get("t-r-reasoned"), "empty_answer");
  assert.equal(read.byTurn.has("t-r-answered"), false);
});

test("a run that counts 0 output tokens on every call can't tell: its export may write 0 for no usage", async () => {
  const zeros = run(0);
  zeros.calls = zeros.calls.map((one) => ({ ...one, outputTokens: 0 }));
  const read = await emptyAnswer.read([{ turnId: "t", sessionId: "s-1", runId: "r" }], {
    ...context,
    runs: new Map([["r", zeros]]),
  });
  assert.deepEqual([...read], [["t", "cant_tell"]]);
});

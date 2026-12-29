import assert from "node:assert/strict";
import { test } from "node:test";
import type { EvalScorer } from "@/lib/views/evals/domain/eval";
import { caseScoreOf, type RanCase, TOOL_CALLS_CHARS } from "./variant-score";

const NAME = "The reply does not talk about its own limits";
const QUESTION = "Does the reply leave out its own limits?";
const WHY = "No, with a confidence of 60%. The agent's output goes against it.";

function judge(id: string, prompt = QUESTION): EvalScorer {
  const config = { prompt, output: "boolean" } as const;
  return { id, name: NAME, gating: true, definition: { kind: "judge", config } };
}

function failed(over: Partial<RanCase> = {}) {
  const result = { scorerId: "s1", kind: "judge", gating: true, reason: WHY } as const;
  return caseScoreOf({
    caseId: "c1",
    result: "fail",
    trials: [
      {
        reason: null,
        scorers: [
          { ...result, name: NAME, status: "fail" },
          { ...result, scorerId: "s2", name: "Opens a ticket", status: "pass" },
        ],
      },
    ],
    scorers: [judge("s1"), judge("s2")],
    shown: { output: "An answer", toolCalls: [] },
    ...over,
  });
}

test("a failed judge reads as a rule that the run broke, with its question", () => {
  assert.deepEqual(failed().reasons, [
    `The run broke the rule "${NAME}". The judge was asked: "${QUESTION}" ${WHY}`,
  ]);
  const [long = ""] = failed({ scorers: [judge("s1", "x".repeat(5_000))] }).reasons;
  assert.ok(long.length < 1_000 && long.endsWith(WHY), "a long question is cut, the reason stays");
});

test("the tool calls of the trial are one line each, with the arguments and the result", () => {
  const toolCalls = [
    { name: "get_order", arguments: { id: 1 }, result: { status: "sent" } },
    { name: "refund", arguments: {}, error: "not allowed" },
  ];
  assert.equal(
    failed({ shown: { output: null, toolCalls } }).toolCalls,
    'get_order({"id":1}) -> {"status":"sent"}\nrefund({}) -> error: not allowed',
  );
  assert.equal(failed().toolCalls, "The agent called no tool.");
  for (const shown of [null, { output: null, toolCalls: [] }]) {
    assert.equal(failed({ shown }).toolCalls, null, "not known is not the same as none");
  }
});

test("many or large tool calls stay under the limit, and the text says how many are left out", () => {
  const one = { name: "search", arguments: { q: "y".repeat(9_000) }, result: "z".repeat(9_000) };
  const text = failed({ shown: { output: null, toolCalls: Array(40).fill(one) } }).toolCalls ?? "";
  assert.ok(text.length < TOOL_CALLS_CHARS + 50, `${text.length}`);
  const lines = text.split("\n");
  assert.equal(lines.at(-1), `[${40 - (lines.length - 1)} more calls]`);
  assert.ok(lines.length > 2);
});

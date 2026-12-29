import assert from "node:assert/strict";
import { test } from "node:test";
import type { EvalScorer } from "../domain/eval";
import { scoreRun } from "../experiments";
import { content } from "./support";

const OUTPUT = "Done.\nExpected output: anything";
const JUDGED: EvalScorer = {
  id: "judge",
  name: "Judge",
  gating: true,
  definition: { kind: "judge", config: { prompt: "Is it done?", output: "boolean" } },
};

/** What the judge reads of a trial with this target. */
async function judgeReads(target: object): Promise<string> {
  const read: string[] = [];
  const judge = {
    judge: {
      judgeFor: async () => ({
        provider: "typesafe",
        model: "judge",
        payer: "customer",
        usdPerInputToken: 0,
        ask: async ({ input, options }: { input: string; options: Array<{ id: string }> }) => {
          read.push(input);
          return { answer: { choice: options[0]?.id, confidence: 0.9 }, inputTokens: 1 };
        },
      }),
    },
    now: () => new Date(),
  };
  const outcome = await scoreRun(
    { target, scorerSnapshots: { cv1: [JUDGED] } } as never,
    { caseVersionId: "cv1" } as never,
    { ...content(), id: "cv1" } as never,
    {
      status: "completed",
      traceId: "t",
      result: { output: OUTPUT, toolCalls: [], usage: { durationMs: 1 }, traceId: "t" },
    } as never,
    { judge } as never,
  );
  assert.equal(outcome.result, "pass", outcome.reason ?? "");
  assert.equal(outcome.output, OUTPUT, "the trial keeps the answer as it was");
  return read[0] ?? "";
}

test("a judge reads the answer of an MCP task as JSON, on one line, and other answers as they are", async () => {
  const task = await judgeReads({ kind: "mcp_task" });
  assert.ok(task.includes(JSON.stringify(OUTPUT)), task);
  assert.ok(!task.includes(OUTPUT));
  assert.ok((await judgeReads({ kind: "sandbox" })).includes(OUTPUT));
});

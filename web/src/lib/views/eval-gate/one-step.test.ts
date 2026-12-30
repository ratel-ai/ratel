import assert from "node:assert/strict";
import { test } from "node:test";
import type { CloudMessage } from "@/lib/ingest/cloud-schema";
import type { ModelCall } from "./calls";
import { type AgentModel, type ReplayMessage, SpendMeter, standInModels } from "./models";
import { MAX_FULL_CALLS, replayStep, stepOf } from "./one-step";
import type { RunRecord } from "./types";

const AT = new Date(Date.UTC(2026, 10, 1));

/** A run of some tool calls and an answer. The numbers in `failed` are tool calls that failed. */
function runOf(toolCalls: number, failed: number[] = []): { run: RunRecord; calls: ModelCall[] } {
  const messages: CloudMessage[] = [
    { role: "user", content: [{ type: "text", text: "Fix the build." }] },
  ];
  const calls: ModelCall[] = [];
  const add = (output: CloudMessage, finish: "tool_call" | "stop") => {
    messages.push(output);
    calls.push({
      turnId: "t1",
      occurredAt: AT,
      model: "claude-sonnet-4-6",
      finishReason: finish,
      costUsd: 0.01,
      latencyMs: 100,
      inputTokens: 100,
      outputTokens: 10,
      payload: {
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        ts: AT.toISOString(),
        system: "You write code.",
        tools: [{ name: "bash", description: "Runs a command.", parameters: { type: "object" } }],
        messages: [...messages],
        finish_reason: finish,
      },
    });
  };
  for (let index = 0; index < toolCalls; index += 1) {
    const id = `call_${index}`;
    const args = { command: `step ${index}` };
    add(
      { role: "assistant", content: [{ type: "tool_call", id, name: "bash", arguments: args }] },
      "tool_call",
    );
    messages.push({
      role: "tool",
      tool_call_id: id,
      content: failed.includes(index) ? `{"error":"failed ${index}"}` : `result ${index}`,
    });
  }
  add({ role: "assistant", content: [{ type: "text", text: "Done." }] }, "stop");
  const run: RunRecord = {
    turnId: "t1",
    traceId: null,
    startedAt: AT.toISOString(),
    taskId: null,
    durationMs: 1_000,
    steps: [],
  };
  return { run, calls };
}

test("the step is the call that led to the first tool error", () => {
  const { run, calls } = runOf(8, [3, 5]);
  const step = stepOf(run, calls);
  assert.deepEqual(
    step?.calls.map(({ args }) => args),
    [{ command: "step 3" }],
  );
  assert.deepEqual(
    step?.done.map(({ result }) => result),
    ["result 0", "result 1", "result 2"],
  );
  assert.equal(step?.recording.history.length, 7, "the question, and three calls with answers");
});

test("without an error, the step is the last call", () => {
  const { run, calls } = runOf(8);
  const step = stepOf(run, calls);
  assert.deepEqual([step?.text, step?.calls, step?.done.length], ["Done.", [], 8]);
});

test("a run of six model calls has no single step", () => {
  const short = runOf(MAX_FULL_CALLS - 1);
  assert.equal(short.calls.length, MAX_FULL_CALLS);
  assert.equal(stepOf(short.run, short.calls), null);
  const long = runOf(MAX_FULL_CALLS);
  assert.ok(stepOf(long.run, long.calls));
});

test("a step costs one agent call, with the new prompt, and no tool runs", async () => {
  const { run, calls } = runOf(8, [3]);
  const step = stepOf(run, calls);
  assert.ok(step);
  const asked: Array<{ system?: string; messages: readonly ReplayMessage[] }> = [];
  const agent: AgentModel = {
    model: "claude-opus-5-5",
    standIn: false,
    async next({ system, messages }) {
      asked.push({ system, messages });
      return {
        text: "",
        calls: [{ id: "new", name: "bash", args: { command: "other" } }],
        usage: { inputTokens: 100, outputTokens: 10 },
        latencyMs: 10,
        model: "claude-opus-5-5",
      };
    },
  };
  const next = await replayStep(
    run,
    step,
    {
      models: { ...standInModels(), agent: () => agent },
      spend: new SpendMeter(1),
      maxSteps: 8,
      toolDefs: new Map(),
    },
    { text: "You test first.", append: null },
  );
  assert.ok(next.ok);
  assert.deepEqual(
    next.calls.map(({ args }) => args),
    [{ command: "other" }],
  );
  assert.equal(next.tookRecordedPath, true, "it called the same tool");
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.system, "You test first.");
  assert.deepEqual(asked[0]?.messages, step.recording.history);
});

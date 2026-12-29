import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunTimelineSpan } from "@/lib/views/traces/run-timeline";
import { repeatedToolNote, traceCheck } from "./trace-check";

const span = (over: Partial<RunTimelineSpan>): RunTimelineSpan => ({
  spanId: "s",
  parentSpanId: null,
  name: "span",
  spanClass: "other",
  statusCode: 0,
  startedAt: "2026-12-15T10:00:00.000Z",
  endedAt: "2026-12-15T10:00:01.000Z",
  durationMs: 1000,
  attributes: {},
  ...over,
});

const chat = span({ spanId: "chat", operationName: "chat", spanClass: "llm" });
const tool = (attributes: Record<string, unknown> = {}) =>
  span({ spanId: "tool", operationName: "execute_tool", spanClass: "tool", attributes });

const state = (spans: RunTimelineSpan[]) => traceCheck(spans).map((item) => [item.id, item.ok]);

test("a full trace: model calls, tool calls and what the tools took and gave", () => {
  assert.deepEqual(state([chat, tool({ "gen_ai.tool.call.arguments": "{}" })]), [
    ["model", true],
    ["tools", true],
    ["tool_content", true],
  ]);
});

test("a tool call's result alone counts as content", () => {
  assert.deepEqual(state([chat, tool({ "gen_ai.tool.call.result": "ok" })]).at(-1), [
    "tool_content",
    true,
  ]);
});

test("tool calls with no input or output: the check says to turn on content capture", () => {
  const items = traceCheck([chat, tool()]);
  const content = items.find((item) => item.id === "tool_content");
  assert.equal(content?.ok, false);
  assert.match(content?.fix ?? "", /content capture/);
});

test("a run with no tool call says so, and says nothing of tool content", () => {
  assert.deepEqual(state([chat]), [
    ["model", true],
    ["tools", false],
  ]);
});

test("the console's test trace is one model call", () => {
  assert.deepEqual(state([span({ operationName: "chat", name: "chat test-model" })]), [
    ["model", true],
    ["tools", false],
  ]);
});

test("a trace of tool spans only has no model call", () => {
  assert.deepEqual(state([tool()])[0], ["model", false]);
});

test("a span classed as a tool counts without the operation name", () => {
  assert.equal(
    traceCheck([span({ spanClass: "tool" })]).find((item) => item.id === "tools")?.ok,
    true,
  );
});

test("what the trace carries has no sentence; what it lacks has one, the thing to change", () => {
  for (const item of traceCheck([chat, tool({ "gen_ai.tool.call.arguments": "{}" })])) {
    assert.equal(item.fix, null, item.id);
  }
  for (const item of traceCheck([tool()])) {
    if (item.ok) continue;
    assert.ok(item.fix && item.fix.split(" ").length <= 14, `${item.id}: ${item.fix}`);
  }
});

test("content capture is worth words only for a tool that ran again with nothing to tell why", () => {
  const search = { "gen_ai.tool.name": "search_kb" };
  assert.match(
    repeatedToolNote([chat, tool(search), tool(search)]) ?? "",
    /^search_kb ran 2 times\. /,
  );
  assert.equal(repeatedToolNote([chat, tool(search), tool({ "gen_ai.tool.name": "pay" })]), null);
  assert.equal(
    repeatedToolNote([tool(search), tool({ ...search, "gen_ai.tool.call.arguments": "{}" })]),
    null,
  );
});

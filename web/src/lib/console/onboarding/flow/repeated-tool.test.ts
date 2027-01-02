import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunTimelineSpan } from "@/lib/views/traces/run-timeline";
import { repeatedToolNote } from "./repeated-tool";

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

test("the result of a call alone tells it apart, and a span classed as a tool counts", () => {
  const search = { "gen_ai.tool.name": "search_kb" };
  const classed = span({ spanClass: "tool", attributes: search });
  assert.match(repeatedToolNote([classed, classed]) ?? "", /^search_kb ran 2 times\. /);
  assert.equal(
    repeatedToolNote([classed, tool({ ...search, "gen_ai.tool.call.result": "ok" })]),
    null,
  );
});

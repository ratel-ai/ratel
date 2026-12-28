import assert from "node:assert/strict";
import { test } from "node:test";
import { toOtelSpanRows } from "@/lib/ingest/otlp/span-rows";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import { feedbackAttributes } from "./capture";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ARGS = JSON.stringify({ tool_name: "search_docs", message: "Expected 3 results, got none." });

function span(name: string, attributes: Record<string, unknown>, kind = 1): DecodedSpan {
  return {
    traceId: "b".repeat(32),
    spanId: "3".repeat(16),
    parentSpanId: null,
    name,
    kind,
    startUnixMs: 1_700_000_000_000,
    endUnixMs: 1_700_000_000_200,
    attributes,
    events: [],
    statusCode: 0,
    resourceAttributes: {},
    scopeName: null,
  } as unknown as DecodedSpan;
}

const DIALECTS = {
  openinference: (tool: string) =>
    span(tool, {
      "openinference.span.kind": "TOOL",
      "tool.name": tool,
      "input.value": ARGS,
    }),
  traceloop: (tool: string) =>
    span(`${tool}.tool`, {
      "traceloop.span.kind": "tool",
      "traceloop.entity.name": tool,
      "traceloop.entity.input": ARGS,
    }),
  langsmith: (tool: string) =>
    span(tool, { "langsmith.span.kind": "tool", "tool.name": tool, "input.value": ARGS }),
  mcp: (tool: string) =>
    span(
      `tools/call ${tool}`,
      { "mcp.method.name": "tools/call", "gen_ai.tool.call.arguments": ARGS },
      3,
    ),
};

/** The attributes that the stored row keeps. */
function stored(decoded: DecodedSpan, on: boolean): Record<string, unknown> {
  const feedback = on ? feedbackAttributes([decoded]) : undefined;
  const [row] = toOtelSpanRows(PROJECT, [decoded], undefined, { feedback });
  return row?.attributes ?? {};
}

for (const [dialect, tool] of Object.entries(DIALECTS)) {
  test(`${dialect}: a feedback call keeps its name and its arguments`, () => {
    const kept = stored(tool("mcp__docs__give_feedback"), true);
    assert.equal(kept["gen_ai.tool.name"], "mcp__docs__give_feedback");
    assert.equal(kept["gen_ai.tool.call.arguments"], ARGS);
  });

  test(`${dialect}: another tool, or the switch off, keeps what it kept before`, () => {
    for (const [name, on] of [
      ["submit_feedback", true],
      ["search_docs", true],
      ["give_feedback", false],
    ] as const) {
      const kept = stored(tool(name), on);
      assert.equal(kept["gen_ai.tool.call.arguments"], undefined, name);
      assert.equal(kept["gen_ai.tool.name"], undefined, name);
    }
  });
}

test("the envelope that a tracer puts around the arguments is taken off", () => {
  const args = JSON.parse(ARGS);
  const envelopes: [string, unknown][] = [
    ["traceloop.entity.input", { args: [], kwargs: args }],
    ["traceloop.entity.input", { args: [args], kwargs: {} }],
    ["traceloop.entity.input", { input_str: "{'tool_name': 1}", inputs: args }],
    ["gen_ai.prompt", { input: ARGS }],
  ];
  for (const [key, value] of envelopes) {
    const wrapped = span("give_feedback", {
      "traceloop.span.kind": "tool",
      [key]: JSON.stringify(value),
    });
    const kept = stored(wrapped, true)["gen_ai.tool.call.arguments"];
    assert.deepEqual(JSON.parse(String(kept)), args, JSON.stringify(value));
  }
});

test("an execute_tool span keeps the same row with the switch on or off", () => {
  const call = span("execute_tool give_feedback", {
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": "give_feedback",
    "gen_ai.tool.call.id": "call-1",
    "gen_ai.tool.call.arguments": ARGS,
    "gen_ai.tool.call.result": "Thanks",
  });
  assert.deepEqual(stored(call, true), stored(call, false));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { toOtelSpanRows } from "./span-rows";
import type { AttrMap, DecodedEvent, DecodedSpan } from "./types";

// RP-1807: time to first token, stored per model call at ingest; null when the span does not say.

const START = 1_750_000_000_000;

function modelCall(attributes: AttrMap = {}, events: DecodedEvent[] = []): DecodedSpan {
  return {
    traceId: "0123456789abcdef0123456789abcdef",
    spanId: "0123456789abcdef",
    parentSpanId: null,
    name: "chat gpt-5",
    kind: 3,
    startUnixMs: START,
    endUnixMs: START + 2_000,
    attributes: { "gen_ai.request.model": "gpt-5", ...attributes },
    events,
    statusCode: 1,
    resourceAttributes: {},
    scopeName: "agent",
  };
}

const ttftOf = (span: DecodedSpan) => toOtelSpanRows("project-1", [span])[0]?.ttftMs;

test("the semconv attribute gen_ai.response.time_to_first_chunk, in seconds", () => {
  assert.equal(ttftOf(modelCall({ "gen_ai.response.time_to_first_chunk": 0.85 })), 850);
});

test("the Vercel AI SDK attribute ai.response.msToFirstChunk, in ms", () => {
  assert.equal(ttftOf(modelCall({ "ai.response.msToFirstChunk": 420.5 })), 420.5);
});

test("the ai.stream.firstChunk event: its own msToFirstChunk, else its time after the start", () => {
  const event = (attributes: AttrMap): DecodedEvent => ({
    name: "ai.stream.firstChunk",
    timeUnixMs: START + 300,
    attributes,
  });
  assert.equal(ttftOf(modelCall({}, [event({ "ai.response.msToFirstChunk": 310 })])), 310);
  assert.equal(ttftOf(modelCall({}, [event({})])), 300);
});

test("no first-chunk time, a value that is not a time, or a span that is not a model call: null", () => {
  assert.equal(ttftOf(modelCall()), null);
  assert.equal(ttftOf(modelCall({ "gen_ai.response.time_to_first_chunk": -1 })), null);
  assert.equal(ttftOf(modelCall({ "ai.response.msToFirstChunk": "soon" })), null);
  const tool: DecodedSpan = {
    ...modelCall({ "ai.response.msToFirstChunk": 420 }),
    name: "execute_tool search",
    attributes: { "gen_ai.operation.name": "execute_tool", "ai.response.msToFirstChunk": 420 },
  };
  assert.equal(ttftOf(tool), null);
});

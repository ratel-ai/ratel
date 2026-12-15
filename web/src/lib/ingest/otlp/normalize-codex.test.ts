import assert from "node:assert/strict";
import { test } from "node:test";
import { GEN_AI } from "./constants";
import { groupSpans, isExecuteTool, isModelCall } from "./group";
import { codexSpans } from "./normalize-codex";
import { toRows } from "./reconstruct";
import type { AttrMap, DecodedEvent, DecodedSpan } from "./types";

/**
 * Codex CLI (`codex-rs/otel`) puts no `gen_ai.*` key on its spans. It records each model
 * response and each tool run as a span event on its `codex_otel.trace_safe` target:
 * `codex.sse_event` (`event.kind` = `response.completed`, with token counts) and
 * `codex.tool_result`. Their numbers come as strings (`%` fields). These tests use that shape.
 */

const CONVERSATION = "0199a7c4-5b1e-7c32-9d1f-3a2b4c5d6e7f";

const common: AttrMap = {
  "event.timestamp": "2026-12-14T10:00:00.000Z",
  "conversation.id": CONVERSATION,
  "app.version": "0.177.4",
  originator: "codex_cli_rs",
  "terminal.type": "iTerm.app",
  model: "gpt-5-codex",
  slug: "gpt-5-codex",
};

function event(name: string, timeUnixMs: number, attributes: AttrMap): DecodedEvent {
  // tracing-opentelemetry names a span event after its source line; `event.name` says which it is.
  return {
    name: "event codex-rs/otel/src/events.rs:1",
    timeUnixMs,
    attributes: { ...common, "event.name": name, ...attributes },
  };
}

function completed(timeUnixMs: number, tokens: AttrMap = {}): DecodedEvent {
  return event("codex.sse_event", timeUnixMs, {
    "event.kind": "response.completed",
    input_token_count: "1200",
    output_token_count: "180",
    cached_token_count: 1000,
    reasoning_token_count: 64,
    tool_token_count: "1380",
    ttft_ms: 350,
    ...tokens,
  });
}

function toolResult(timeUnixMs: number, attributes: AttrMap = {}): DecodedEvent {
  return event("codex.tool_result", timeUnixMs, {
    tool_name: "shell",
    tool_namespace: "functions",
    call_id: "call_abc",
    duration_ms: "250",
    success: "true",
    output_truncated: false,
    ...attributes,
  });
}

function span(events: DecodedEvent[], p: Partial<DecodedSpan> = {}): DecodedSpan {
  return {
    traceId: "a".repeat(32),
    spanId: "b".repeat(16),
    parentSpanId: null,
    name: "session_task.turn",
    kind: 1,
    startUnixMs: 1_000,
    endUnixMs: 9_000,
    attributes: {},
    events,
    statusCode: 0,
    resourceAttributes: { "service.name": "codex_cli_rs" },
    scopeName: "codex_otel",
    ...p,
  };
}

test("a completed response becomes one model call with its model, tokens and session", () => {
  const turn = span([
    event("codex.api_request", 1_500, { duration_ms: "400", "http.response.status_code": 200 }),
    completed(3_000),
  ]);
  const added = codexSpans([turn]);

  assert.equal(added.length, 1);
  const [call] = added;
  assert.ok(isModelCall(call));
  assert.equal(call.traceId, turn.traceId);
  assert.equal(call.parentSpanId, turn.spanId);
  assert.equal(call.attributes[GEN_AI.operationName], "chat");
  assert.equal(call.attributes[GEN_AI.requestModel], "gpt-5-codex");
  assert.equal(call.attributes[GEN_AI.conversationId], CONVERSATION);
  assert.equal(call.attributes[GEN_AI.usageInputTokens], 1200);
  assert.equal(call.attributes[GEN_AI.usageOutputTokens], 180);
  assert.equal(call.attributes[GEN_AI.usageCacheRead], 1000);
  assert.equal(call.attributes[GEN_AI.usageReasoning], 64);
  assert.equal(call.attributes["gen_ai.response.time_to_first_chunk"], 0.35);
  // The request started when its api_request event says (its time less its duration).
  assert.equal(call.startUnixMs, 1_100);
  assert.equal(call.endUnixMs, 3_000);
  assert.equal(call.resourceAttributes["service.name"], "codex_cli_rs");
  assert.equal(call.statusCode, 0);
});

test("a tool result becomes an execute_tool span under the model call that asked for it", () => {
  const turn = span([
    completed(3_000),
    toolResult(3_400),
    completed(5_000),
    toolResult(5_600, { call_id: "call_def", tool_name: "apply_patch", success: "false" }),
  ]);
  const added = codexSpans([turn]);

  const calls = added.filter(isModelCall);
  const tools = added.filter(isExecuteTool);
  assert.equal(calls.length, 2);
  assert.equal(tools.length, 2);

  const [shell, patch] = tools;
  assert.equal(shell.attributes[GEN_AI.toolName], "shell");
  assert.equal(shell.attributes[GEN_AI.toolCallId], "call_abc");
  assert.equal(shell.attributes[GEN_AI.conversationId], CONVERSATION);
  assert.equal(shell.startUnixMs, 3_150);
  assert.equal(shell.endUnixMs, 3_400);
  assert.equal(shell.statusCode, 0);
  assert.equal(shell.parentSpanId, calls[0].spanId);
  assert.equal(patch.parentSpanId, calls[1].spanId);
  assert.equal(patch.statusCode, 2);
});

test("grouped, the calls carry their tokens and the tool each one asked for", () => {
  const turn = span([
    completed(3_000),
    toolResult(3_400),
    completed(5_000, { input_token_count: "2000" }),
  ]);
  const rows = toRows("proj-1", groupSpans([turn, ...codexSpans([turn])]));

  assert.equal(rows.length, 2);
  assert.equal(rows[0].event.model, "gpt-5-codex");
  assert.equal(rows[0].event.inputTokens, 1200);
  assert.equal(rows[0].event.outputTokens, 180);
  assert.equal(rows[0].event.cachedTokens, 1000);
  assert.equal(rows[0].metric.toolsByName?.shell?.calls, 1);
  assert.equal(rows[1].event.inputTokens, 2000);
});

test("ids are the same each time, so a batch sent again stores the same spans", () => {
  const turn = span([completed(3_000), toolResult(3_400)]);
  const first = codexSpans([turn]).map((s) => s.spanId);
  const second = codexSpans([structuredClone(turn)]).map((s) => s.spanId);
  assert.deepEqual(first, second);
  for (const id of first) assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal(new Set(first).size, first.length);
});

test("the provider comes from the conversation's codex.conversation_starts event", () => {
  const start = span([event("codex.conversation_starts", 1_000, { provider_name: "openai" })], {
    spanId: "c".repeat(16),
  });
  const turn = span([completed(3_000)]);
  const [call] = codexSpans([start, turn]);
  assert.equal(call.attributes[GEN_AI.providerName], "openai");
});

test("leaves other spans, and other Codex events, alone", () => {
  const plain = span([], { name: "fs.read_file" });
  const failed = span([
    event("codex.sse_event", 2_000, {
      "event.kind": "response.completed",
      "error.message": "stream closed",
    }),
  ]);
  const delta = span([
    event("codex.sse_event", 2_000, {
      "event.kind": "response.output_text.delta",
      duration_ms: "1",
    }),
  ]);
  const prompt = span([event("codex.user_prompt", 2_000, { prompt_length: "12" })]);
  const foreign = span([
    {
      name: "codex.sse_event",
      timeUnixMs: 2_000,
      attributes: { "event.kind": "response.completed", input_token_count: "5" },
    },
  ]);
  assert.deepEqual(codexSpans([plain, failed, delta, prompt, foreign]), []);
});

test("a span that already is a model call or a tool call gets no second one", () => {
  const call = span([completed(3_000)], {
    attributes: { [GEN_AI.operationName]: "chat", [GEN_AI.requestModel]: "gpt-5" },
  });
  const tool = span([toolResult(3_400)], {
    attributes: { [GEN_AI.operationName]: "execute_tool", [GEN_AI.toolName]: "shell" },
  });
  assert.deepEqual(codexSpans([call, tool]), []);
});

test("does not change the spans it reads", () => {
  const turn = span([completed(3_000), toolResult(3_400)]);
  const before = structuredClone(turn);
  codexSpans([turn]);
  assert.deepEqual(turn, before);
});

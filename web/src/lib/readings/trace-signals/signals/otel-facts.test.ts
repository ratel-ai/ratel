import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveModelCalls } from "@/lib/ingest/otlp/derive-model-calls";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import {
  buildOtelFacts,
  modelCallCutOff,
  type OtelFactRow,
  otelTraceIdOf,
} from "@/lib/readings/trace-signals/signals/otel-facts";

function row(over: Partial<OtelFactRow> & Pick<OtelFactRow, "id" | "type">): OtelFactRow {
  return {
    traceId: "t1",
    errorType: null,
    resultEmpty: null,
    argHash: null,
    inputTokens: null,
    outputTokens: null,
    menu: null,
    ...over,
  };
}

test("step facts keep only calls that carry a fact, keyed by trace event id", () => {
  const facts = buildOtelFacts([
    row({ id: "e1", type: "invoke_error", errorType: "ToolNotFound" }),
    row({ id: "e2", type: "invoke_error" }),
    row({ id: "e3", type: "invoke_end", resultEmpty: true }),
    row({ id: "e4", type: "invoke_end", argHash: "abc" }),
    row({ id: "e5", type: "invoke_end" }),
  ]);
  assert.deepEqual(facts.stepFacts.get("e1"), {
    errorType: "ToolNotFound",
    resultEmpty: null,
    argHash: null,
    agent: null,
  });
  assert.equal(
    facts.stepFacts.get("e2")?.errorType,
    "error",
    "an error without a type still reads as an error",
  );
  assert.equal(facts.stepFacts.get("e3")?.resultEmpty, true);
  assert.equal(facts.stepFacts.get("e4")?.argHash, "abc");
  assert.equal(facts.stepFacts.has("e5"), false, "a plain ok call adds nothing");
  assert.equal(facts.traces.size, 0, "tool calls are not model round trips");
});

test("model calls fold per trace: round trips, tokens, the menu union and the calls that carried one", () => {
  const facts = buildOtelFacts([
    row({
      id: "m1",
      type: "otlp_model_call",
      inputTokens: 100,
      outputTokens: 10,
      menu: ["a", "b"],
    }),
    row({
      id: "m2",
      type: "otlp_model_call",
      inputTokens: 50,
      outputTokens: null,
      menu: ["b", "c"],
    }),
    row({ id: "m3", type: "otlp_model_call", inputTokens: null, outputTokens: 5 }),
    row({ id: "m4", type: "otlp_model_call", traceId: "t2", menu: [] }),
    row({ id: "m5", type: "otlp_model_call", traceId: null, menu: ["x"] }),
  ]);
  const t1 = facts.traces.get("t1");
  assert.equal(t1?.modelCalls, 3);
  assert.equal(t1?.inputTokens, 150);
  assert.equal(t1?.outputTokens, 15);
  assert.deepEqual([...(t1?.menus ?? [])].sort(), ["a", "b", "c"]);
  assert.equal(t1?.menuCalls, 2);
  assert.equal(facts.traces.get("t2")?.menuCalls, 0, "an empty menu is no menu");
  assert.equal(facts.traces.size, 2, "a model call without a trace is dropped");
});

test("an OTLP-lane turn maps to its trace through its turn key", () => {
  assert.equal(otelTraceIdOf({ lane: "otlp", turnKey: "otlp:abc123" }), "abc123");
  assert.equal(otelTraceIdOf({ lane: "otlp", turnKey: undefined }), null);
  assert.equal(otelTraceIdOf({ lane: "otlp", turnKey: "otlp:" }), null);
  assert.equal(otelTraceIdOf({ lane: "runtime", turnKey: "otlp:abc" }), null, "only the OTLP lane");
  assert.equal(otelTraceIdOf({ lane: "otlp", turnKey: "declared:x" }), null);
});

const model = (id: string, over: Partial<OtelFactRow> = {}): OtelFactRow =>
  row({ id, type: "otlp_model_call", ...over });
const abortedOf = (rows: OtelFactRow[]): boolean | undefined =>
  buildOtelFacts(rows).traces.get("t1")?.aborted;

test("a last model call that says it was aborted cuts the run off", () => {
  for (const finishReason of ["aborted", "Abort", "cancelled", "canceled"]) {
    assert.equal(
      abortedOf([
        model("m1", { finishReason: "tool-calls", outputTokens: 40 }),
        model("m2", { finishReason, outputTokens: 0 }),
      ]),
      true,
      finishReason,
    );
  }
  assert.equal(
    abortedOf([model("m1", { finishReason: "aborted" })]),
    true,
    "the span says so itself: no other call is needed",
  );
});

test("a last model call with no finish reason and no output is cut off only when the trace reports both elsewhere", () => {
  assert.equal(
    abortedOf([model("m1", { finishReason: "tool-calls", outputTokens: 40 }), model("m2")]),
    true,
    "an earlier call reported both, the last one neither",
  );
  assert.equal(
    abortedOf([
      model("m1", { finishReason: "tool-calls", outputTokens: 40 }),
      model("m2", { outputTokens: 0 }),
    ]),
    true,
    "zero output tokens is no output",
  );
  assert.equal(abortedOf([model("m1")]), false, "one silent call proves nothing");
  assert.equal(
    abortedOf([model("m1", { outputTokens: 40 }), model("m2")]),
    false,
    "an SDK that never reports finish reasons",
  );
  assert.equal(
    abortedOf([model("m1", { finishReason: "stop" }), model("m2", { finishReason: null })]),
    false,
    "an SDK that never reports usage",
  );
  assert.equal(
    abortedOf([
      model("m1", { finishReason: "tool-calls", outputTokens: 40 }),
      model("m2", { outputTokens: 12 }),
    ]),
    false,
    "the last call produced output",
  );
});

test("a complete last model call is never cut off, whatever came before", () => {
  assert.equal(
    abortedOf([model("m1", { finishReason: "tool-calls", outputTokens: 40 })]),
    false,
    "a run that ends on a terminal tool: its last model call asked for the tool",
  );
  assert.equal(
    abortedOf([
      model("m1", { finishReason: "tool-calls", outputTokens: 40 }),
      model("m2", { finishReason: "stop", outputTokens: 0 }),
    ]),
    false,
    "a finish reason that is not an abort stands, even with no usage",
  );
  assert.equal(
    abortedOf([
      model("m1", { finishReason: "aborted" }),
      model("m2", { finishReason: "stop", outputTokens: 9 }),
    ]),
    false,
    "only the last call counts: the run went on after the abort",
  );
  assert.equal(
    abortedOf([
      model("m1", { finishReason: "tool-calls", outputTokens: 40 }),
      model("m2", { errorType: "timeout" }),
    ]),
    false,
    "a failed call is an error, not a silent cut-off",
  );
});

test("the cut-off rule reads one call against what the trace reported before it", () => {
  const silent = { finishReason: null, outputTokens: null, failed: false };
  assert.equal(modelCallCutOff(silent, true), true);
  assert.equal(modelCallCutOff(silent, false), false);
  assert.equal(modelCallCutOff({ ...silent, finishReason: "  " }, true), true, "blank is none");
  assert.equal(modelCallCutOff({ ...silent, finishReason: "aborted", failed: true }, true), false);
});

/** A Beluga turn: one `invoke_agent` span with its summed usage, and a `chat` span per model call. */
function belugaTurn(traceId: string, calls: number): DecodedSpan[] {
  const span = (spanId: string, parent: string | null, attributes: AttrMap): DecodedSpan => ({
    traceId,
    spanId,
    parentSpanId: parent,
    name: String(attributes["gen_ai.operation.name"]),
    kind: 1,
    startUnixMs: 1_750_000_000_000,
    endUnixMs: 1_750_000_001_000,
    attributes,
    events: [],
    statusCode: 0,
    resourceAttributes: { "service.name": "beluga" },
    scopeName: "beluga",
  });
  const usage = (input: number, cacheRead: number, cacheCreation: number): AttrMap => ({
    "gen_ai.usage.input_tokens": input,
    "gen_ai.usage.output_tokens": 1_000,
    "gen_ai.usage.cache_read.input_tokens": cacheRead,
    "gen_ai.usage.cache_creation.input_tokens": cacheCreation,
  });
  const root = "1000000000000000";
  return [
    span(root, null, {
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "claude",
      ...usage(150_000 * calls, 140_000 * calls, 5_000 * calls),
    }),
    ...Array.from({ length: calls }, (_, i) =>
      span(`20000000000000${(i + 10).toString(16).padStart(2, "0")}`, root, {
        "gen_ai.operation.name": "chat",
        "gen_ai.provider.name": "anthropic",
        "gen_ai.request.model": "claude-opus-4-5",
        ...usage(150_000, 140_000, 5_000),
      }),
    ),
  ];
}

test("a turn's input tokens are its chat spans' input tokens, each counted once", () => {
  const traceId = "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1";
  const rows: OtelFactRow[] = deriveModelCalls(belugaTurn(traceId, 12)).map((event) => ({
    id: event.clientEventId,
    type: event.type,
    traceId: event.traceId,
    errorType: event.errorMessage,
    resultEmpty: null,
    argHash: null,
    inputTokens: event.inputTokens,
    outputTokens: event.outputTokens,
    menu: null,
  }));
  const trace = buildOtelFacts(rows).traces.get(traceId);
  assert.equal(trace?.modelCalls, 12, "the invoke_agent span is no model call");
  // gen_ai.usage.input_tokens already holds the cached tokens (cost-split.ts): they are not added.
  assert.equal(trace?.inputTokens, 12 * 150_000);
  assert.equal(trace?.tokensUnread, undefined);
});

test("a model call reporting more input than any context window leaves the trace's tokens unread", () => {
  const facts = buildOtelFacts([
    row({ id: "m1", type: "otlp_model_call", inputTokens: 150_000 }),
    row({ id: "m2", type: "otlp_model_call", inputTokens: 531_487_695 }),
    row({ id: "m3", type: "otlp_model_call", inputTokens: 150_000 }),
  ]);
  const trace = facts.traces.get("t1");
  assert.equal(trace?.modelCalls, 3);
  assert.equal(trace?.tokensUnread, true);
  assert.equal(trace?.inputTokens, 0, "a part of the trace's tokens never reads as all of them");
});

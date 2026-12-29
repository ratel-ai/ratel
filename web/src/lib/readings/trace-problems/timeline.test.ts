import assert from "node:assert/strict";
import { test } from "node:test";
import { testSession } from "./testing";
import { buildTimelines, timelineSpanMs } from "./timeline";
import type { ProblemEventRow } from "./types";

let seq = 0;
function row(type: string, at: number, extra: Partial<ProblemEventRow> = {}): ProblemEventRow {
  seq += 1;
  return {
    id: `e${String(seq).padStart(4, "0")}`,
    type,
    sessionId: "s1",
    at,
    invocationId: null,
    toolId: null,
    tookMs: null,
    error: null,
    argsBytes: null,
    argHash: null,
    requestedToolId: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    ...extra,
  };
}

test("a start pairs with its end or its error into one call", () => {
  const rows = [
    row("invoke_start", 1_000, { invocationId: "i1", toolId: "get_task", argsBytes: 120 }),
    row("invoke_end", 1_400, { invocationId: "i1", toolId: "get_task", tookMs: 400 }),
    row("invoke_start", 2_000, {
      invocationId: "i2",
      toolId: "update_task",
      argsBytes: 300,
      requestedToolId: "edit_task",
    }),
    row("invoke_error", 2_250, {
      invocationId: "i2",
      toolId: "update_task",
      tookMs: 250,
      error: "Task not found",
    }),
  ];
  const [timeline] = buildTimelines(rows);
  assert.equal(timeline!.calls.length, 2);
  const [ok, failed] = timeline!.calls;
  assert.deepEqual(
    {
      toolId: ok!.toolId,
      at: ok!.at,
      outcome: ok!.outcome,
      tookMs: ok!.tookMs,
      error: ok!.error,
      eventId: ok!.eventId,
      argsKey: ok!.argsKey,
      argsExact: ok!.argsExact,
    },
    {
      toolId: "get_task",
      at: 1_000,
      outcome: "ok",
      tookMs: 400,
      error: null,
      eventId: rows[1]!.id,
      argsKey: "s:120",
      argsExact: false,
    },
  );
  assert.deepEqual(
    {
      at: failed!.at,
      outcome: failed!.outcome,
      tookMs: failed!.tookMs,
      error: failed!.error,
      eventId: failed!.eventId,
      requestedToolId: failed!.requestedToolId,
    },
    {
      at: 2_000,
      outcome: "error",
      tookMs: 250,
      error: "Task not found",
      eventId: rows[3]!.id,
      requestedToolId: "edit_task",
    },
  );
});

test("an end or error without a start is a whole call", () => {
  const rows = [
    row("invoke_end", 1_000, {
      invocationId: "x1",
      toolId: "list_tasks",
      tookMs: 90,
      argHash: "abc",
    }),
    row("invoke_error", 2_000, { toolId: "list_tasks", tookMs: 70, error: "validation_failed" }),
    row("gateway_invoke", 3_000, { toolId: "search_docs", tookMs: 30 }),
    row("gateway_error", 4_000, { toolId: "search_docs", error: "500 Internal Server Error" }),
    row("skill_invoke", 5_000, { toolId: "triage" }),
  ];
  const [timeline] = buildTimelines(rows);
  assert.deepEqual(
    timeline!.calls.map((call) => [call.toolId, call.outcome, call.at]),
    [
      ["list_tasks", "ok", 1_000],
      ["list_tasks", "error", 2_000],
      ["search_docs", "ok", 3_000],
      ["search_docs", "error", 4_000],
      ["triage", "ok", 5_000],
    ],
  );
  assert.deepEqual([timeline!.calls[0]!.argsKey, timeline!.calls[0]!.argsExact], ["h:abc", true]);
  assert.equal(timeline!.calls[1]!.argsKey, null);
});

test("a start without an end is an unfinished call", () => {
  const rows = [
    row("invoke_start", 1_000, { invocationId: "i1", toolId: "export_report" }),
    row("invoke_start", 2_000, { invocationId: "i2", toolId: "get_task" }),
    row("invoke_end", 2_100, { invocationId: "i2", toolId: "get_task", tookMs: 100 }),
  ];
  const [timeline] = buildTimelines(rows);
  assert.deepEqual(
    timeline!.calls.map((call) => [call.toolId, call.outcome, call.tookMs]),
    [
      ["export_report", "unfinished", null],
      ["get_task", "ok", 100],
    ],
  );
});

test("calls are ordered by time whatever order the rows came in, a start before the end at the same instant", () => {
  const rows = [
    row("invoke_end", 5_000, { invocationId: "b", toolId: "second", tookMs: 0 }),
    row("invoke_start", 5_000, { invocationId: "b", toolId: "second" }),
    row("search", 4_000),
    row("invoke_end", 3_500, { invocationId: "a", toolId: "first", tookMs: 500 }),
    row("invoke_start", 3_000, { invocationId: "a", toolId: "first" }),
  ];
  const forward = buildTimelines(rows)[0]!;
  const backward = buildTimelines([...rows].reverse())[0]!;
  assert.deepEqual(forward, backward);
  assert.deepEqual(
    forward.steps.map((step) => (step.kind === "call" ? step.call.toolId : "search")),
    ["first", "search", "second"],
  );
  assert.deepEqual(
    forward.calls.map((call) => call.outcome),
    ["ok", "ok"],
  );
});

test("sessions are kept apart, oldest first, and rows without a session or a tool are left out", () => {
  const rows = [
    row("invoke_end", 9_000, { sessionId: "late", toolId: "a" }),
    row("invoke_end", 1_000, { sessionId: "early", toolId: "a" }),
    row("invoke_end", 2_000, { sessionId: null, toolId: "a" }),
    row("invoke_end", 3_000, { sessionId: "early", toolId: null }),
    row("index_churn", 4_000, { sessionId: "early", toolId: "a" }),
    // The same invocation id in another session is another call.
    row("invoke_start", 5_000, { sessionId: "early", invocationId: "i1", toolId: "b" }),
    row("invoke_end", 9_500, { sessionId: "late", invocationId: "i1", toolId: "b" }),
  ];
  const timelines = buildTimelines(rows);
  assert.deepEqual(
    timelines.map((timeline) => timeline.sessionId),
    ["early", "late"],
  );
  assert.deepEqual(
    timelines[0]!.calls.map((call) => [call.toolId, call.outcome]),
    [
      ["a", "ok"],
      ["b", "unfinished"],
    ],
  );
  assert.deepEqual(
    timelines[1]!.calls.map((call) => [call.toolId, call.outcome]),
    [
      ["a", "ok"],
      ["b", "ok"],
    ],
  );
});

test("searches are steps, model calls carry tokens and a cost stored or priced on read", () => {
  const rows = [
    row("search", 1_000),
    row("gateway_search", 2_000),
    row("invoke_end", 3_000, { toolId: "get_task" }),
    row("otlp_model_call", 1_500, {
      model: "claude-sonnet-4-5",
      inputTokens: 1_000_000,
      outputTokens: 0,
    }),
    row("otlp_model_call", 2_500, {
      model: "claude-sonnet-4-5",
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.25,
    }),
    row("otlp_model_call", 3_500, { model: "no-such-model", inputTokens: 10, outputTokens: 5 }),
  ];
  const [timeline] = buildTimelines(rows);
  assert.deepEqual(
    timeline!.steps.map((step) => step.kind),
    ["search", "search", "call"],
  );
  assert.equal(timeline!.calls.length, 1);
  assert.deepEqual(
    timeline!.modelCalls.map((call) => call.tokens),
    [1_000_000, 15, 15],
  );
  assert.ok((timeline!.modelCalls[0]!.costUsd ?? 0) > 0);
  assert.equal(timeline!.modelCalls[1]!.costUsd, 0.25);
  assert.equal(timeline!.modelCalls[2]!.costUsd, null);
  assert.equal(timelineSpanMs([timeline!]), 2_500);
  assert.equal(timelineSpanMs([]), 0);
});

test("a model call keeps how long it took only where its row carries it", () => {
  const session = testSession("timed-model").model(900, 40).call("read");
  const rows = session.rows.map((row) =>
    row.type === "otlp_model_call" ? { ...row, tookMs: 1_800 } : row,
  );
  assert.equal(buildTimelines(rows)[0]!.modelCalls[0]!.tookMs, 1_800);
  // A row without a time gives a model call without the field, as before.
  assert.equal("tookMs" in buildTimelines(session.rows)[0]!.modelCalls[0]!, false);
});

test("a model call stored with no cost has the price of its own day", () => {
  const costOn = (day: string) =>
    buildTimelines([
      row("otlp_model_call", Date.parse(day), {
        model: "gpt-5.6-sol",
        inputTokens: 100_000,
        outputTokens: 0,
      }),
    ])[0]!.modelCalls[0]!.costUsd;
  assert.equal(costOn("2026-11-30T12:00:00Z"), 0.4);
  assert.equal(costOn("2026-12-01T12:00:00Z"), 0.5);
});

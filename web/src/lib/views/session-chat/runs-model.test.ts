import assert from "node:assert/strict";
import { test } from "node:test";
import { type RunSpanRow, sessionRuns } from "@/lib/views/session-chat/runs-model";

/**
 * A conversation of an agent host read as runs (RTL-410): Beluga MCP sends an
 * `invoke_agent claude|codex` root per run and the calls that agent made to
 * its tools, no model spans and no words.
 */

const T0 = Date.parse("2026-11-20T10:00:00Z");
let n = 0;

function span(traceId: string, opts: Partial<RunSpanRow> & { at: number; ms: number }): RunSpanRow {
  n += 1;
  return {
    traceId,
    spanId: `s${n}`,
    parentSpanId: null,
    name: "invoke_agent claude",
    operation: "invoke_agent",
    statusCode: 0,
    attributes: {},
    agentKey: null,
    ...opts,
    startedAt: new Date(T0 + opts.at).toISOString(),
    endedAt: new Date(T0 + opts.at + opts.ms).toISOString(),
    durationMs: opts.ms,
  };
}

function tool(
  traceId: string,
  parent: string,
  name: string,
  at: number,
  ms: number,
  extra: Partial<RunSpanRow> = {},
) {
  return span(traceId, {
    parentSpanId: parent,
    name: `execute_tool ${name}`,
    operation: "execute_tool",
    attributes: { "gen_ai.tool.name": name, ...(extra.attributes ?? {}) },
    at,
    ms,
    ...(extra.statusCode !== undefined ? { statusCode: extra.statusCode } : {}),
  });
}

test("each root is a run, in order, with its caller, outcome and calls", () => {
  const r1 = span("t1", { at: 0, ms: 60_000, attributes: { "gen_ai.agent.name": "claude" } });
  const r2 = span("t2", {
    at: 120_000,
    ms: 30_000,
    name: "invoke_agent codex",
    attributes: { "ratel.run.outcome": "failed", "service.version": "3.8.0" },
  });
  const r3 = span("t3", {
    at: 300_000,
    ms: 10_000,
    statusCode: 2,
    attributes: { "error.type": "timeout" },
  });
  const rows = [
    tool("t2", r2.spanId, "plan_gate", 125_000, 40, {
      statusCode: 2,
      attributes: { "error.type": "validation" },
    }),
    r3,
    tool("t1", r1.spanId, "task_get", 18_000, 26),
    tool("t1", r1.spanId, "plan_update", 20_000, 300),
    r1,
    r2,
  ];
  const read = sessionRuns(rows);
  assert.equal(read.runs.length, 3);
  assert.equal(read.failedRuns, 2);
  assert.equal(read.totalCalls, 3);
  const [first, second, third] = read.runs;
  assert.equal(first!.index, 1);
  assert.equal(first!.caller, "claude");
  assert.equal(first!.failed, false);
  assert.deepEqual(
    first!.calls.map((c) => [c.tool, c.startOffsetMs, c.durationMs, c.failed]),
    [
      ["task_get", 18_000, 26, false],
      ["plan_update", 20_000, 300, false],
    ],
  );
  assert.equal(first!.toolMs, 326);
  assert.equal(Math.round(first!.toolShare * 10_000) / 10_000, 0.0054);
  // A failed ratel.run.outcome fails the run; the caller comes from the root's name.
  assert.equal(second!.caller, "codex");
  assert.equal(second!.failed, true);
  assert.equal(second!.version, "3.8.0");
  assert.equal(second!.calls[0]!.errorType, "validation");
  assert.equal(second!.errorType, "validation");
  // A root that errored fails the run though it called nothing.
  assert.equal(third!.failed, true);
  assert.equal(third!.errorType, "timeout");
  assert.equal(third!.calls.length, 0);
});

test("a tool server's run is its one root tool call", () => {
  const root = span("t9", {
    at: 0,
    ms: 80,
    name: "execute_tool search_docs",
    operation: "execute_tool",
    statusCode: 2,
    attributes: { "gen_ai.tool.name": "search_docs", "error.type": "tool_error" },
  });
  const read = sessionRuns([root]);
  assert.equal(read.runs.length, 1);
  assert.equal(read.runs[0]!.caller, null);
  assert.equal(read.runs[0]!.failed, true);
  assert.deepEqual(
    read.runs[0]!.calls.map((c) => [c.tool, c.failed, c.errorType]),
    [["search_docs", true, "tool_error"]],
  );
});

test("a run whose last call failed counts as failed; a run that recovered does not", () => {
  const ok = span("a", { at: 0, ms: 1_000 });
  const bad = span("b", { at: 5_000, ms: 1_000 });
  const read = sessionRuns([
    ok,
    tool("a", ok.spanId, "x", 10, 5, { statusCode: 2 }),
    tool("a", ok.spanId, "x", 20, 5),
    bad,
    tool("b", bad.spanId, "y", 5_010, 5, { statusCode: 2 }),
  ]);
  assert.deepEqual(
    read.runs.map((r) => r.failed),
    [false, true],
  );
});

test("runs past the cap are counted, not shown", () => {
  const rows = Array.from({ length: 5 }, (_, i) => span(`r${i}`, { at: i * 1_000, ms: 10 }));
  const read = sessionRuns(rows, { maxRuns: 3 });
  assert.equal(read.runs.length, 3);
  assert.equal(read.hiddenRuns, 2);
  assert.deepEqual(
    read.runs.map((r) => r.traceId),
    ["r0", "r1", "r2"],
  );
});

test("a workflow run is named by its workflow, not by an agent that its calls name", () => {
  const root = span("w", {
    at: 0,
    ms: 1_000,
    name: "invoke_workflow order-sync",
    operation: "invoke_workflow",
  });
  const call = tool("w", root.spanId, "get_order", 10, 5, {
    attributes: { "gen_ai.agent.name": "pricing" },
  });
  assert.equal(sessionRuns([root, call]).runs[0]!.caller, "order-sync");
});

test("a marked invocation below an HTTP root says who ran and whether the run failed", () => {
  const server = span("h", {
    at: 0,
    ms: 1_000,
    name: "POST /orders",
    operation: null,
    agentKey: "order-service",
  });
  const run = span("h", {
    at: 10,
    ms: 900,
    parentSpanId: server.spanId,
    name: "invoke_agent pricing",
    statusCode: 2,
    attributes: { "gen_ai.agent.invocation.root": true, "error.type": "timeout" },
  });
  const [read] = sessionRuns([server, run]).runs;
  assert.equal(read!.caller, "pricing");
  assert.equal(read!.failed, true);
  assert.equal(read!.errorType, "timeout");
  assert.equal(read!.durationMs, 1_000);
});

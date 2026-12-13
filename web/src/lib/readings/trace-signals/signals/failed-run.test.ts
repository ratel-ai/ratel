import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NO_OTEL_EXTRAS,
  otelDayOf,
  otelTurnExtras,
} from "@/lib/readings/trace-signals/signals/otel-day";
import { call, otelWorld, trace } from "@/lib/readings/trace-signals/signals/otel-test-fixtures";
import { runFailed } from "@/lib/readings/trace-signals/signals/run-outcome";
import type { SignalTurn } from "@/lib/readings/trace-signals/signals/types";
import { buildRunSummary, type RunSpan } from "@/lib/synthesis/traces/v2/run-summary";
import { runStatus } from "@/lib/synthesis/traces/v2/runs";

/**
 * FCI-40, FCI-73: one definition of a failed run on every page. A run failed when its root span
 * failed, a failure was reported, or its last step (the latest model call or tool call) failed:
 * `runFailed`. The Runs list, the
 * run summary (Traces), and the Agent health days (Overview and Health) all decide with it.
 */

const T0 = Date.parse("2026-12-01T10:00:00.000Z");

function span(overrides: Partial<RunSpan> & { spanId: string; at?: number }): RunSpan {
  const startedAt = new Date(T0 + (overrides.at ?? 0));
  return {
    parentSpanId: "root",
    name: "step",
    spanClass: "other",
    operationName: null,
    model: null,
    startedAt,
    endedAt: new Date(startedAt.getTime() + 10),
    durationMs: 10,
    statusCode: 1,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    searchQuery: null,
    searchTarget: null,
    searchHitCount: null,
    attributes: {},
    ...overrides,
  };
}

const root = span({ spanId: "root", parentSpanId: null, name: "agent.run", durationMs: 100 });
const model = (spanId: string, at: number, statusCode = 1) =>
  span({ spanId, at, spanClass: "llm_call", statusCode });
const tool = (spanId: string, at: number, statusCode = 1) =>
  span({ spanId, at, spanClass: "tool", name: `execute_tool ${spanId}`, statusCode });

function turnOf(calls: Parameters<typeof trace>[0]): SignalTurn {
  const [turn] = otelWorld([trace(calls)]).turns;
  return turn!;
}

test("last step failed: the run failed on every surface", () => {
  const spans = [root, model("m1", 10), tool("t1", 20), model("m2", 30, 2)];
  assert.equal(buildRunSummary(spans).status, "failed");
  assert.equal(runStatus({ statusCode: 1, rootFailed: false, lastStepFailed: true }), "failed");
  const turn = turnOf([call("search"), call("reply")]);
  assert.equal(otelDayOf(turn, { ...NO_OTEL_EXTRAS, lastStepFailed: true }).completed, 0);
  assert.equal(
    runFailed({
      hasRoot: true,
      rootFailed: false,
      reported: null,
      lastStepFailed: true,
      lastModelCallCutOff: false,
    }),
    true,
  );
});

test("an earlier step failed and the last step succeeded: the run did not fail", () => {
  const retriedModel = [root, model("m1", 10, 2), model("m2", 30)];
  const recoveredTool = [root, model("m1", 10), tool("t1", 20, 2), model("m2", 30)];
  for (const spans of [retriedModel, recoveredTool]) {
    const summary = buildRunSummary(spans);
    assert.equal(summary.status, "completed");
    assert.equal(summary.totals.failedSpans, 1, "the failed step still shows on its own");
  }
  assert.equal(runStatus({ statusCode: 1, rootFailed: false, lastStepFailed: false }), "completed");
  const turn = turnOf([call("search", { error: "timeout" }), call("reply")]);
  assert.equal(otelDayOf(turn).completed, 1);
});

test("a failed tool call is the last step when no model call comes after it", () => {
  assert.equal(buildRunSummary([root, model("m1", 10), tool("t1", 20, 2)]).status, "failed");
  assert.equal(
    buildRunSummary([root, model("m1", 10), tool("t1", 20, 2), model("m2", 30)]).status,
    "completed",
    "the model call after it is the last step",
  );
});

test("OpenTelemetry-only runs: the last step decides (FCI-73)", () => {
  const day = (spec: Parameters<typeof trace>[1], calls: Parameters<typeof trace>[0]) => {
    const world = otelWorld([trace(calls, spec)]);
    const [one] = world.turns;
    return otelDayOf(one!, otelTurnExtras(one!, world.facts)).completed;
  };
  // No model call: the tool calls are the steps.
  assert.equal(day({}, [call("find"), call("notify")]), 1, "last step ok");
  assert.equal(day({}, [call("find"), call("notify", { error: "timeout" })]), 0, "last failed");
  assert.equal(day({}, [call("find", { error: "timeout" }), call("notify")]), 1, "earlier failed");
  // With model calls: the answer after the tools is the last step, unless the run ends on a tool.
  const failedLast = [call("find"), call("notify", { error: "timeout" })];
  assert.equal(day({ modelCalls: 2 }, failedLast), 1, "a model call answered after it");
  assert.equal(day({ modelCalls: 2, endsOnTool: true }, failedLast), 0, "it ended on the tool");
  assert.equal(
    day({ endings: [{}, { error: "overloaded" }] }, [call("find")]),
    0,
    "a failed last model call",
  );
});

test("a run with no steps did not fail, unless its root did", () => {
  assert.equal(buildRunSummary([root]).status, "completed");
  assert.equal(buildRunSummary([{ ...root, statusCode: 2 }]).status, "failed");
  assert.equal(runStatus({ statusCode: 1 }), "completed");
  assert.equal(runStatus({ statusCode: 2 }), "failed");
  assert.equal(
    runFailed({
      hasRoot: true,
      rootFailed: false,
      reported: null,
      lastStepFailed: false,
      lastModelCallCutOff: false,
    }),
    false,
  );
});

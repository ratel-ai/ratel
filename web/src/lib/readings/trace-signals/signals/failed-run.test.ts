import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_OTEL_EXTRAS, otelDayOf } from "@/lib/readings/trace-signals/signals/otel-day";
import { call, otelWorld, trace } from "@/lib/readings/trace-signals/signals/otel-test-fixtures";
import { runFailed } from "@/lib/readings/trace-signals/signals/run-outcome";
import type { SignalTurn } from "@/lib/readings/trace-signals/signals/types";
import { buildRunSummary, type RunSpan } from "@/lib/synthesis/traces/v2/run-summary";
import { runStatus } from "@/lib/synthesis/traces/v2/runs";

/**
 * FCI-40: one definition of a failed run on every page. A run failed when its last step failed
 * (its root span, its reported outcome or its last model call): `runFailed`. The Runs list, the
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
  assert.equal(
    runStatus({ statusCode: 1, rootFailed: false, lastModelCallFailed: true }),
    "failed",
  );
  const turn = turnOf([call("search"), call("reply")]);
  assert.equal(otelDayOf(turn, { ...NO_OTEL_EXTRAS, lastModelCallFailed: true }).completed, 0);
  assert.equal(
    runFailed({
      hasRoot: true,
      rootFailed: false,
      reported: null,
      lastModelCallFailed: true,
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
  assert.equal(
    runStatus({ statusCode: 1, rootFailed: false, lastModelCallFailed: false }),
    "completed",
  );
  const turn = turnOf([call("search", { error: "timeout" }), call("reply")]);
  assert.equal(otelDayOf(turn).completed, 1);
  const lastToolFailed = turnOf([call("search"), call("reply", { error: "timeout" })]);
  assert.equal(otelDayOf(lastToolFailed).completed, 1, "a tool call is not the run's last step");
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
      lastModelCallFailed: false,
      lastModelCallCutOff: false,
    }),
    false,
  );
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { workflowModelText } from "@/components/console/health/workflow-row-model";
import {
  buildRunTimeline,
  type RunTimelineSpan,
  toolTimeMs,
} from "@/lib/views/traces/run-timeline";
import { linkedModelText } from "@/lib/views/traces/turn-linked";

/**
 * The run timeline (RTL-410) on runs shaped like Beluga MCP: an
 * `invoke_agent claude` root that lasts minutes, and the few quick calls the
 * agent made to the host's tools.
 */

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const iso = (ms: number) => new Date(T0 + ms).toISOString();

function span(
  overrides: Partial<RunTimelineSpan> & Pick<RunTimelineSpan, "spanId">,
): RunTimelineSpan {
  return {
    parentSpanId: "root",
    name: "execute_tool task_get",
    spanClass: "tool",
    operationName: "execute_tool",
    statusCode: 0,
    startedAt: iso(0),
    endedAt: iso(0),
    durationMs: 0,
    attributes: {},
    ...overrides,
  };
}

function call(
  spanId: string,
  tool: string,
  startMs: number,
  ms: number,
  extra: Partial<RunTimelineSpan> = {},
) {
  return span({
    spanId,
    name: `execute_tool ${tool}`,
    attributes: { "gen_ai.tool.name": tool },
    startedAt: iso(startMs),
    endedAt: iso(startMs + ms),
    durationMs: ms,
    ...extra,
  });
}

const ROOT = span({
  spanId: "root",
  parentSpanId: null,
  name: "invoke_agent claude",
  spanClass: "other",
  operationName: "invoke_agent",
  startedAt: iso(0),
  endedAt: iso(180_000),
  durationMs: 180_000,
  attributes: { "service.version": "3.8.0" },
});

test("an agent run: the caller, its release, each call on the run's time axis, and the share in your tools", () => {
  const timeline = buildRunTimeline([
    ROOT,
    call("a", "task_get", 18_000, 30),
    call("b", "plan_update", 60_000, 120, {
      statusCode: 2,
      attributes: { "gen_ai.tool.name": "plan_update", "error.type": "validation" },
    }),
    call("c", "send_to_chat", 170_000, 210),
  ])!;
  assert.equal(timeline.caller, "claude");
  assert.equal(timeline.version, "3.8.0");
  assert.equal(timeline.outcome, "ok");
  assert.equal(timeline.runMs, 180_000);
  assert.deepEqual(
    timeline.calls.map((c) => [c.tool, c.offsetMs, c.durationMs, c.failed, c.errorType]),
    [
      ["task_get", 18_000, 30, false, null],
      ["plan_update", 60_000, 120, true, "validation"],
      ["send_to_chat", 170_000, 210, false, null],
    ],
  );
  assert.equal(timeline.calls[0]!.offsetRatio, 0.1);
  assert.equal(timeline.toolMs, 360);
  assert.equal(timeline.toolShare, 0.002);
  assert.equal(timeline.firstCallMs, 18_000);
  assert.equal(timeline.failedCalls, 1);
  assert.equal(
    timeline.summary,
    "Your tools took 0.2% of this 3 min run. The first call came 18 s in.",
  );
});

test("the run failed when its root errored or ratel.run.outcome said so, even with every call fine", () => {
  const errored = buildRunTimeline([{ ...ROOT, statusCode: 2 }, call("a", "task_get", 1_000, 30)])!;
  assert.equal(errored.outcome, "failed");
  assert.equal(errored.outcomeSource, "status");
  const said = buildRunTimeline([
    { ...ROOT, attributes: { "ratel.run.outcome": "failed" } },
    call("a", "task_get", 1_000, 30),
  ])!;
  assert.equal(said.outcome, "failed");
  assert.equal(said.outcomeSource, "outcome");
  const fine = buildRunTimeline([
    { ...ROOT, attributes: { "ratel.run.outcome": "ok" } },
    call("a", "task_get", 1_000, 30),
  ])!;
  assert.equal(fine.outcome, "ok");
  assert.equal(fine.outcomeSource, "outcome");
});

test("the caller is gen_ai.agent.name when sent, before the root's name", () => {
  const timeline = buildRunTimeline([
    { ...ROOT, attributes: { "gen_ai.agent.name": "codex" } },
    call("a", "task_get", 1_000, 30),
  ])!;
  assert.equal(timeline.caller, "codex");
});

test("overlapping calls count once toward the time in your tools", () => {
  assert.equal(
    toolTimeMs([
      { start: 0, end: 100 },
      { start: 50, end: 150 },
      { start: 300, end: 310 },
    ]),
    160,
  );
});

test("a tool server's run is one call: no share of a run that is only that call", () => {
  const timeline = buildRunTimeline([
    call("only", "list_traces", 0, 420, {
      parentSpanId: null,
      attributes: { "gen_ai.tool.name": "list_traces", "gen_ai.agent.name": "claude-code" },
    }),
  ])!;
  assert.equal(timeline.caller, "claude-code");
  assert.equal(timeline.calls.length, 1);
  assert.equal(timeline.toolShare, null);
  assert.equal(timeline.summary, "One call to list_traces, 420 ms.");
});

test("a run with no tool call says so, and no spans is no timeline", () => {
  const timeline = buildRunTimeline([ROOT])!;
  assert.equal(timeline.calls.length, 0);
  assert.equal(timeline.toolShare, 0);
  assert.equal(timeline.summary, "This run called none of your tools.");
  assert.equal(buildRunTimeline([]), null);
});

/** The words a linked run and a linked workflow print. */

test("a workflow's model line: cost, model calls, time in the model", () => {
  assert.equal(
    workflowModelText({ costUsd: 0.031, modelCalls: 4, modelShare: 0.7 }),
    "$0.03 a run · 4 model calls · 70% of the time in the model",
  );
  assert.equal(
    workflowModelText({ costUsd: null, modelCalls: 1, modelShare: 0.42 }),
    "1 model call · 42% of the time in the model",
  );
});

test("a linked run's model line on its Traces page", () => {
  assert.equal(
    linkedModelText({ modelCalls: 4, costUsd: 0.027, modelMs: 6_200 }),
    "4 model calls · $0.03 · 6.2 s in the model",
  );
  assert.equal(
    linkedModelText({ modelCalls: 1, costUsd: null, modelMs: 800 }),
    "1 model call · 800 ms in the model",
  );
});

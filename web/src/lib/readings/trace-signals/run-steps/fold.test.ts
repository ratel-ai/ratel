import assert from "node:assert/strict";
import { test } from "node:test";
import { foldRunSteps, type StepSpan } from "@/lib/readings/trace-signals/run-steps/fold";

/**
 * Run steps (ADR-0020): a run's steps, grouped by conversation id or else by trace, read from spans
 * with no project kind. Every number comes from the steps the spans show.
 */

const T0 = Date.parse("2026-12-01T10:00:00Z");
let spanCounter = 0;

function span(over: Partial<StepSpan> & Pick<StepSpan, "traceId" | "name">): StepSpan {
  spanCounter += 1;
  return {
    spanId: `s${spanCounter}`,
    parentSpanId: null,
    sessionId: null,
    spanClass: "other",
    operationName: null,
    model: null,
    searchQuery: null,
    searchTarget: null,
    attributes: {},
    startedAt: new Date(T0 + spanCounter * 1000),
    durationMs: 100,
    statusCode: 0,
    ...over,
  };
}

const tool = (traceId: string, name: string, over: Partial<StepSpan> = {}) =>
  span({ traceId, name: `execute_tool ${name}`, spanClass: "tool", ...over });
const model = (traceId: string, over: Partial<StepSpan> = {}) =>
  span({ traceId, name: "chat gpt-5", spanClass: "llm_call", model: "gpt-5", ...over });

test("a trace without a conversation is one run; its steps keep their order and names", () => {
  const flows = foldRunSteps([
    span({ traceId: "t1", name: "invoke_agent planner", operationName: "invoke_agent" }),
    span({ traceId: "t1", name: "Memory read" }),
    model("t1"),
    tool("t1", "lookup_order"),
  ]);
  assert.equal(flows.runs, 1);
  assert.deepEqual(
    flows.shapes[0]?.steps.map((s) => [s.kind, s.label]),
    [
      ["agent", "planner"],
      ["step", "Memory read"],
      ["model", "gpt-5"],
      ["tool", "lookup_order"],
    ],
  );
});

test("each turn (trace) is a run; its conversation only links the turns", () => {
  const flows = foldRunSteps([
    tool("t1", "search_docs", { sessionId: "conv-1" }),
    model("t1", { sessionId: "conv-1" }),
    tool("t2", "search_docs", { sessionId: "conv-1" }),
    model("t2", { sessionId: "conv-1" }),
    tool("t3", "search_docs"),
    model("t3"),
  ]);
  assert.equal(flows.runs, 3, "three turns, though two share a conversation");
  assert.equal(flows.conversations, 2, "conv-1, and t3 standing alone");
  assert.equal(flows.shapes.length, 1, "the three turns are one flow");
  assert.equal(flows.shapes[0]?.runs, 3);
  assert.equal(flows.shapes[0]?.conversations, 2);
  assert.deepEqual(
    flows.shapes[0]?.steps.map((s) => s.label),
    ["search_docs", "gpt-5"],
  );
});

test("a long conversation's turns group into common step sequences instead of one unique sequence", () => {
  const turns = Array.from({ length: 12 }, (_, i) => [
    tool(`turn-${i}`, "task_get", { sessionId: "conv-long" }),
    tool(`turn-${i}`, "plan_update", { sessionId: "conv-long" }),
  ]).flat();
  const flows = foldRunSteps(turns);
  assert.equal(flows.shapes[0]?.runs, 12);
});

test("an enclosing step's own time leaves out the steps inside it", () => {
  const root = span({
    traceId: "t1",
    name: "invoke_agent planner",
    operationName: "invoke_agent",
    startedAt: new Date(T0),
    durationMs: 10_000,
  });
  const flows = foldRunSteps([
    root,
    model("t1", { parentSpanId: root.spanId, startedAt: new Date(T0 + 100), durationMs: 6_000 }),
    tool("t1", "fetch", {
      parentSpanId: root.spanId,
      startedAt: new Date(T0 + 6_200),
      durationMs: 3_000,
    }),
  ]);
  const agent = flows.steps.find((s) => s.kind === "agent");
  assert.equal(agent?.medianMs, 10_000, "the total, as before");
  assert.equal(agent?.medianOwnMs, 1_000, "its own time: 10 s less the 9 s of its steps");
  const gpt = flows.steps.find((s) => s.kind === "model");
  assert.equal(gpt?.medianOwnMs, 6_000, "a model call's HTTP span is part of its own time");
});

test("a span inside a model or tool call is part of that step, not a step of its own", () => {
  const call = model("t1");
  const flows = foldRunSteps([
    call,
    span({ traceId: "t1", name: "POST /v1/chat", parentSpanId: call.spanId }),
    tool("t1", "lookup_order"),
  ]);
  assert.deepEqual(
    flows.shapes[0]?.steps.map((s) => s.label),
    ["gpt-5", "lookup_order"],
  );
});

test("fail rate, retries and latency per step; a retry is the same step right after it failed", () => {
  const flows = foldRunSteps([
    tool("t1", "fetch", { statusCode: 2, durationMs: 300 }),
    tool("t1", "fetch", { durationMs: 100 }),
    model("t1", { durationMs: 1000 }),
    tool("t2", "fetch", { durationMs: 200 }),
    model("t2", { durationMs: 2000, statusCode: 2 }),
  ]);
  const fetch = flows.steps.find((s) => s.label === "fetch");
  assert.equal(fetch?.calls, 3);
  assert.equal(fetch?.failed, 1);
  assert.equal(fetch?.retries, 1);
  assert.equal(fetch?.medianMs, 200);
  const gpt = flows.steps.find((s) => s.kind === "model");
  assert.equal(gpt?.failed, 1);
  assert.equal(flows.shapes.length, 1, "repeats collapse: both runs are fetch > gpt-5");
  assert.equal(flows.shapes[0]?.runs, 2);
  assert.equal(flows.shapes[0]?.finished, 1, "a run whose last step failed did not finish");
  assert.deepEqual(
    flows.shapes[0]?.steps.map((s) => [s.label, s.calls, s.retries]),
    [
      ["fetch", 3, 1],
      ["gpt-5", 2, 0],
    ],
  );
});

test("transitions count how runs move from one step to the next, repeats collapsed", () => {
  const flows = foldRunSteps([
    tool("t1", "a"),
    tool("t1", "a"),
    tool("t1", "b"),
    tool("t2", "a"),
    tool("t2", "c"),
    tool("t3", "a"),
    tool("t3", "b"),
  ]);
  const edge = (from: string, to: string) =>
    flows.transitions.find(
      (t) =>
        flows.steps.find((s) => s.key === t.from)?.label === from &&
        flows.steps.find((s) => s.key === t.to)?.label === to,
    )?.n;
  assert.equal(edge("a", "b"), 2);
  assert.equal(edge("a", "c"), 1);
  assert.equal(edge("a", "a"), undefined, "a repeat is a retry or a loop, not a hop");
  assert.equal(flows.shapes[0]?.runs, 2, "the commonest shape first");
});

test("run time spans from the first step's start to the last step's end", () => {
  const flows = foldRunSteps([
    tool("t1", "a", { startedAt: new Date(T0), durationMs: 500 }),
    tool("t1", "b", { startedAt: new Date(T0 + 4000), durationMs: 1000 }),
  ]);
  assert.equal(flows.shapes[0]?.medianMs, 5000);
});

test("no spans, no runs: nothing is expected, so nothing is missing", () => {
  const flows = foldRunSteps([]);
  assert.equal(flows.runs, 0);
  assert.deepEqual(flows.steps, []);
  assert.deepEqual(flows.shapes, []);
});

test("bounded: past the step cap, rare steps fold into one Other step", () => {
  const spans = Array.from({ length: 30 }, (_, i) => tool(`t${i}`, `tool_${i}`));
  const flows = foldRunSteps(spans, { maxStepKeys: 10 });
  assert.ok(flows.steps.length <= 11);
  assert.ok(flows.steps.some((s) => s.key === "other"));
  assert.equal(flows.runs, 30);
});

test("a run whose enclosing step failed did not finish, though its last call worked", () => {
  const root = span({
    traceId: "t1",
    name: "invoke_agent codex",
    operationName: "invoke_agent",
    startedAt: new Date(T0),
    durationMs: 60_000,
    statusCode: 2,
  });
  const flows = foldRunSteps([
    root,
    tool("t1", "task_get", { parentSpanId: root.spanId, startedAt: new Date(T0 + 1000) }),
  ]);
  assert.equal(
    flows.shapes[0]?.finished,
    0,
    "the step that ended last is the agent, and it failed",
  );
});

test("a decision is a step by its span's name, as it was before decisions had a kind", () => {
  const steps = (attributes: Record<string, unknown>) =>
    foldRunSteps([
      model("t1", { spanId: "m", startedAt: new Date(T0) }),
      span({
        traceId: "t1",
        spanId: "d",
        name: "decide book_relevance",
        startedAt: new Date(T0 + 1000),
        attributes,
      }),
    ]);
  assert.deepEqual(steps({ "ratel.decision.name": "book_relevance" }), steps({}));
});

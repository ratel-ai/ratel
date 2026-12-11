import assert from "node:assert/strict";
import { test } from "node:test";
import { type DecisionSpan, findDecisions, isDecisionSpan, MAX_DECISION_ITEMS } from "./decision";

const T0 = Date.parse("2026-12-01T10:00:00Z");

function span(over: Partial<DecisionSpan> = {}): DecisionSpan {
  return {
    traceId: "t1",
    spanId: "s1",
    parentSpanId: "root",
    name: "decide book_relevance",
    spanClass: "other",
    operationName: null,
    startedAt: new Date(T0),
    durationMs: 680,
    statusCode: 1,
    model: null,
    parentTool: null,
    attributes: {},
    events: null,
    ...over,
  };
}
const own = (attributes: Record<string, unknown>, over: Partial<DecisionSpan> = {}) =>
  findDecisions([
    span({ attributes: { "ratel.decision.name": "book_relevance", ...attributes }, ...over }),
  ]);

test("a decision span gives its counts, its threshold, its model and its own time", () => {
  const [found] = own(
    {
      "ratel.decision.outcome": "applied",
      "ratel.decision.input_count": 8,
      "ratel.decision.kept_count": 5,
      "ratel.decision.removed_count": 3,
      "ratel.decision.unsure_count": 1,
      "ratel.decision.threshold": 0.1,
    },
    { model: "sieve-1", parentTool: "search_books" },
  );
  assert.deepEqual(found?.decision, {
    name: "book_relevance",
    outcome: "applied",
    input: 8,
    kept: 5,
    removed: 3,
    unsure: 1,
    threshold: 0.1,
    model: "sieve-1",
    items: [],
    notes: [],
  });
  assert.deepEqual(found?.timing, {
    reported: true,
    startedAt: new Date(T0),
    durationMs: 680,
    insideTool: "search_books",
  });
});

test("a number that was not sent, or is not a count, is absent and never zero", () => {
  const [found] = own({
    "ratel.decision.outcome": "applied",
    "ratel.decision.input_count": "many",
    "ratel.decision.removed_count": -3,
    "ratel.decision.kept_count": 2.5,
    "ratel.decision.threshold": "high",
  });
  const { input, kept, removed, unsure, threshold } = found!.decision;
  assert.deepEqual([input, kept, removed, unsure, threshold], [null, null, null, null, null]);
});

test("a count sent as text is read", () => {
  assert.equal(own({ "ratel.decision.input_count": "8" })[0]?.decision.input, 8);
});

test("two of the three counts give the third one, and the decision says so", () => {
  const [kept] = own({ "ratel.decision.input_count": 8, "ratel.decision.removed_count": 3 });
  assert.equal(kept?.decision.kept, 5);
  assert.deepEqual(kept?.decision.notes, ["kept_worked_out"]);
  const [removed] = own({ "ratel.decision.input_count": 8, "ratel.decision.kept_count": 5 });
  assert.equal(removed?.decision.removed, 3);
  assert.deepEqual(removed?.decision.notes, ["removed_worked_out"]);
  const [input] = own({ "ratel.decision.kept_count": 5, "ratel.decision.removed_count": 3 });
  assert.equal(input?.decision.input, null, "some items may be in neither count");
});

test("an unsure count apart from the kept one is folded in only when the numbers prove it", () => {
  const [apart] = own({
    "ratel.decision.input_count": 8,
    "ratel.decision.kept_count": 4,
    "ratel.decision.removed_count": 3,
    "ratel.decision.unsure_count": 1,
  });
  assert.equal(apart?.decision.kept, 5);
  assert.deepEqual(apart?.decision.notes, ["unsure_counted_apart"]);
  const [odd] = own({
    "ratel.decision.input_count": 8,
    "ratel.decision.kept_count": 2,
    "ratel.decision.removed_count": 3,
  });
  assert.deepEqual([odd?.decision.kept, odd?.decision.removed], [2, 3]);
  assert.deepEqual(odd?.decision.notes, ["counts_disagree"]);
  const [more] = own({ "ratel.decision.input_count": 2, "ratel.decision.removed_count": 3 });
  assert.equal(more?.decision.kept, null);
  assert.deepEqual(more?.decision.notes, ["counts_disagree"]);
});

test("more unsure items than kept ones cannot be right", () => {
  const [found] = own({
    "ratel.decision.input_count": 8,
    "ratel.decision.removed_count": 3,
    "ratel.decision.unsure_count": 7,
  });
  assert.deepEqual(found?.decision.notes, ["counts_disagree"]);
  assert.equal(found?.decision.kept, null);
});

test("a decision that did not finish keeps its outcome, and no count is worked out for it", () => {
  const [timeout] = own({
    "ratel.decision.outcome": "timeout",
    "ratel.decision.input_count": 6,
  });
  assert.equal(timeout?.decision.outcome, "timeout");
  assert.deepEqual([timeout?.decision.kept, timeout?.decision.removed], [null, null]);
  assert.equal(own({ "ratel.decision.outcome": "skipped" })[0]?.decision.outcome, "skipped");
  assert.equal(own({}, { statusCode: 2 })[0]?.decision.outcome, "error");
});

test("with no outcome, only a removed item proves that the decision was applied", () => {
  assert.equal(own({ "ratel.decision.removed_count": 1 })[0]?.decision.outcome, "applied");
  assert.equal(own({ "ratel.decision.removed_count": 0 })[0]?.decision.outcome, null);
  assert.equal(own({ "ratel.decision.outcome": "maybe" })[0]?.decision.outcome, null);
});

test("items come from the span's events, without one that has no id, and are bounded", () => {
  const item = (id: unknown, verdict?: string, probability?: unknown) => ({
    name: "ratel.decision.item",
    timeUnixMs: T0,
    attributes: {
      "ratel.decision.item.id": id,
      ...(verdict ? { "ratel.decision.item.verdict": verdict } : {}),
      ...(probability === undefined ? {} : { "ratel.decision.item.probability": probability }),
    },
  });
  const [found] = own(
    {},
    {
      events: [
        item("a1", "keep", 0.97),
        item("a2", "remove", 0.03),
        item(7, "unsure", 1.4),
        item("", "keep"),
        item("a4", "other"),
        { name: "another.event", timeUnixMs: T0, attributes: { "ratel.decision.item.id": "x" } },
      ],
    },
  );
  assert.deepEqual(found?.decision.items, [
    { id: "a1", verdict: "keep", probability: 0.97 },
    { id: "a2", verdict: "remove", probability: 0.03 },
    { id: "7", verdict: "unsure", probability: null },
    { id: "a4", verdict: null, probability: null },
  ]);
  const many = Array.from({ length: MAX_DECISION_ITEMS + 5 }, (_, i) => item(`i${i}`, "keep"));
  assert.equal(own({}, { events: many })[0]?.decision.items.length, MAX_DECISION_ITEMS);
});

test("a decision on the run's root or on another step's span has no time of its own", () => {
  const attributes = { "ratel.decision.name": "d", "ratel.decision.removed_count": 1 };
  const root = findDecisions([
    span({ parentSpanId: null, operationName: "invoke_agent", attributes, durationMs: 9_000 }),
  ])[0];
  assert.deepEqual(root?.timing, {
    reported: false,
    durationMs: null,
    carrier: "run",
    carrierStartedAt: new Date(T0),
    afterTool: null,
  });
  const tool = findDecisions([
    span({ spanClass: "tool", operationName: "execute_tool", attributes }),
  ])[0];
  assert.equal(tool?.timing.reported, false);
  assert.equal(tool?.timing.reported === false && tool.timing.carrier, "step");
});

test("only the attribute makes a decision span: never the span's name", () => {
  assert.equal(isDecisionSpan({ "ratel.decision.name": "x" }), true);
  assert.equal(isDecisionSpan({ "ratel.decision.name": "  " }), false);
  assert.equal(isDecisionSpan({ "ratel.decision.input_count": 8 }), false);
  assert.deepEqual(findDecisions([span()]), []);
});

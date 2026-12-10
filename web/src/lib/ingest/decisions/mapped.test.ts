import assert from "node:assert/strict";
import { test } from "node:test";
import type { DecisionMapping } from "@/lib/ingest/attribute-mappings/decision";
import { type DecisionSpan, findDecisions } from "./decision";

/** Decisions that a project sends under its own names (ADR-0026). */

const T0 = Date.parse("2026-12-01T10:00:00Z");
const MAPPING: DecisionMapping = {
  name: "Book relevance",
  fields: {
    input: "branch.sift.seen",
    kept: "branch.sift.sure",
    removed: "branch.sift.out",
    unsure: "branch.sift.maybe",
    duration_ms: "branch.sift.ms",
    skipped: "branch.sift.passed",
    timeout: "branch.sift.late",
    error: "branch.sift.broke",
  },
  afterTool: "search_books",
};

function span(attributes: Record<string, unknown>, over: Partial<DecisionSpan> = {}): DecisionSpan {
  return {
    traceId: "t1",
    spanId: "root",
    parentSpanId: null,
    name: "invoke_agent library-desk",
    spanClass: "other",
    operationName: "invoke_agent",
    startedAt: new Date(T0),
    durationMs: 12_000,
    statusCode: 1,
    model: "claude-haiku-5-5",
    parentTool: null,
    attributes,
    events: null,
    ...over,
  };
}
const child = (attributes: Record<string, unknown>, over: Partial<DecisionSpan> = {}) =>
  span(attributes, {
    spanId: "c1",
    parentSpanId: "root",
    name: "sift",
    operationName: null,
    startedAt: new Date(T0 + 4_000),
    durationMs: 640,
    ...over,
  });
const branch = (values: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [`branch.sift.${key}`, value]));
const ZEROS = { passed: 0, late: 0, broke: 0 };
const find = (spans: DecisionSpan[], mapping: DecisionMapping = MAPPING) =>
  findDecisions(spans, [mapping]);

test("the root's own keys make a decision with no start, after the tool the project named", () => {
  const [found, ...more] = find([
    span(branch({ ...ZEROS, seen: 8, sure: 4, out: 3, maybe: 1, ms: 655, runs: 1 })),
  ]);
  assert.equal(more.length, 0);
  assert.deepEqual(found?.decision, {
    name: "Book relevance",
    outcome: "applied",
    input: 8,
    kept: 5,
    removed: 3,
    unsure: 1,
    threshold: null,
    // The root's model is not the one that decided.
    model: null,
    items: [],
    notes: ["unsure_counted_apart"],
  });
  assert.deepEqual(found?.timing, {
    reported: false,
    durationMs: 655,
    carrier: "run",
    carrierStartedAt: new Date(T0),
    afterTool: "search_books",
  });
});

test("with no mapping, or another one, the same span is no decision", () => {
  const spans = [span(branch({ seen: 8, out: 3 }))];
  assert.deepEqual(findDecisions(spans), []);
  assert.deepEqual(find(spans, { ...MAPPING, fields: { input: "other.seen" } }), []);
});

test("a run that was skipped reads as skipped, and not as one that kept everything", () => {
  const [found] = find([span(branch({ ...ZEROS, runs: 0, passed: 1 }))]);
  assert.equal(found?.decision.outcome, "skipped");
  assert.deepEqual([found?.decision.kept, found?.decision.removed], [null, null]);
});

test("a timeout and an error win over counts that removed nothing", () => {
  const outcome = (values: Record<string, unknown>) =>
    find([span(branch({ ...ZEROS, ...values }))])[0]?.decision.outcome;
  assert.equal(outcome({ seen: 8, out: 0, late: 1 }), "timeout");
  assert.equal(outcome({ seen: 8, broke: true }), "error");
  assert.equal(outcome({ passed: "true" }), "skipped");
});

test("items that were removed prove a decision, and a bad run beside it is noted", () => {
  const [found] = find([span(branch({ ...ZEROS, seen: 8, out: 3, late: 1 }))]);
  assert.equal(found?.decision.outcome, "applied");
  assert.ok(found?.decision.notes.includes("also_ended_badly"));
});

test("zeros in each signal and no count is no decision: nothing happened in that run", () => {
  assert.deepEqual(find([span(branch({ ...ZEROS, runs: 0 }))]), []);
  assert.deepEqual(find([span(branch({ ms: 12 }))]), []);
});

test("with no removed item, only all the signals at zero say that it was applied", () => {
  const values = { seen: 8, out: 0 };
  assert.equal(find([span(branch({ ...values, ...ZEROS }))])[0]?.decision.outcome, "applied");
  assert.equal(find([span(branch({ ...values, late: 0 }))])[0]?.decision.outcome, null);
  const partial = { ...MAPPING, fields: { input: "branch.sift.seen", removed: "branch.sift.out" } };
  assert.equal(find([span(branch(values))], partial)[0]?.decision.outcome, null);
});

test("a key that is mapped and not sent is absent, never 0", () => {
  const [found] = find([span(branch({ out: 3 }))]);
  const { input, kept, unsure } = found!.decision;
  assert.deepEqual([input, kept, unsure], [null, null, null]);
  assert.equal(found?.timing.durationMs, null);
});

test("on a span of its own, the decision has the span's time and model", () => {
  const [found] = find([child(branch({ seen: 8, out: 3, ms: 5 }), { model: "sieve-1" })]);
  assert.deepEqual(found?.timing, {
    reported: true,
    startedAt: new Date(T0 + 4_000),
    durationMs: 640,
    insideTool: null,
  });
  assert.equal(found?.decision.model, "sieve-1");
});

test("a run that sums its decisions on the root shows the decisions, not the sum", () => {
  const found = find([
    span(branch({ seen: 12, out: 4 })),
    child(branch({ seen: 8, out: 3 })),
    child(branch({ seen: 4, out: 1 }), { spanId: "c2", startedAt: new Date(T0 + 6_000) }),
  ]);
  assert.deepEqual(
    found.map((item) => item.spanId),
    ["c1", "c2"],
  );
  const one = find([span(branch({ seen: 8, out: 3 })), child(branch({ seen: 8, out: 3 }))]);
  assert.deepEqual(
    one.map((item) => item.spanId),
    ["c1"],
  );
});

test("keys that an instrumentation copies from the root to each span are one decision", () => {
  const values = branch({ seen: 8, out: 3 });
  const found = find([
    span(values),
    child(values),
    child(values, { spanId: "c2", spanClass: "tool", operationName: "execute_tool" }),
    child(values, { spanId: "c3", spanClass: "llm_call", operationName: "chat" }),
  ]);
  assert.deepEqual(
    found.map((item) => item.spanId),
    ["root"],
  );
});

test("each trace is read alone, and so is each mapping", () => {
  const other: DecisionMapping = {
    name: "Order",
    fields: { input: "branch.order.seen" },
    afterTool: null,
  };
  const found = findDecisions(
    [
      span({ ...branch({ seen: 8, out: 3 }), "branch.order.seen": 5 }),
      span(branch({ seen: 2, out: 1 }), { traceId: "t2", startedAt: new Date(T0 + 60_000) }),
    ],
    [MAPPING, other],
  );
  assert.deepEqual(
    found.map((item) => [item.traceId, item.decision.name]),
    [
      ["t1", "Book relevance"],
      ["t1", "Order"],
      ["t2", "Book relevance"],
    ],
  );
});

test("a span that already names a standard decision is not read again through the mapping", () => {
  const found = find([
    child({ ...branch({ seen: 8, out: 3 }), "ratel.decision.name": "book_relevance" }),
  ]);
  assert.deepEqual(
    found.map((item) => item.decision.name),
    ["book_relevance"],
  );
});

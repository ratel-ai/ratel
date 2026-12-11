import assert from "node:assert/strict";
import { test } from "node:test";
import type { DecisionSpan } from "@/lib/ingest/decisions/decision";
import type { DecisionMapping } from "./decision";
import { type PreviewSample, summarizeDecisionPreview } from "./decision-preview";

const MAPPING: DecisionMapping = {
  name: "Book relevance",
  fields: { input: "branch.seen", removed: "branch.out", skipped: "branch.passed" },
  afterTool: "search_books",
};
const root = (traceId: string, attributes: Record<string, unknown>): DecisionSpan => ({
  traceId,
  spanId: `${traceId}-root`,
  parentSpanId: null,
  name: "invoke_agent library-desk",
  spanClass: "other",
  operationName: "invoke_agent",
  startedAt: new Date(0),
  durationMs: 10,
  statusCode: 1,
  model: null,
  parentTool: null,
  attributes,
  events: null,
});
const sample = (over: Partial<PreviewSample> = {}): PreviewSample => ({
  traces: 10,
  sampled: false,
  spans: [],
  toolCalls: new Map(),
  ...over,
});
const summary = (over: Partial<PreviewSample>, mapping = MAPPING) =>
  summarizeDecisionPreview(mapping, sample(over));
const codes = (over: Partial<PreviewSample>, mapping = MAPPING) =>
  summary(over, mapping).warnings.map((warning) => warning.code);

test("it counts the traces with each key, and the traces that would show the step", () => {
  const preview = summary({
    spans: [
      root("a", { "branch.seen": 8, "branch.out": 3, "branch.passed": 0 }),
      root("b", { "branch.passed": 1 }),
      root("c", { "branch.passed": 0 }),
    ],
    toolCalls: new Map([
      ["a", 1],
      ["b", 1],
    ]),
  });
  assert.deepEqual(preview.keys, [
    { field: "input", key: "branch.seen", traces: 1, share: 0.1 },
    { field: "removed", key: "branch.out", traces: 1, share: 0.1 },
    { field: "skipped", key: "branch.passed", traces: 3, share: 0.3 },
  ]);
  assert.deepEqual(preview.decisions, {
    traces: 2,
    share: 0.2,
    steps: 2,
    applied: 1,
    skipped: 1,
    timeout: 0,
    error: 0,
    unknown: 0,
  });
  assert.deepEqual(preview.positions, { ownTime: 0, afterTool: 2, chosen: 0 });
  assert.deepEqual(preview.warnings, []);
});

test("a key that no span has, and a value that is not a number, are warnings", () => {
  const spans = [root("a", { "branch.seen": "[PHONE]", "branch.out": 1 })];
  const found = codes({ spans, toolCalls: new Map([["a", 1]]) });
  assert.deepEqual(found, ["key_not_seen", "unreadable_values"]);
});

test("keys that never make a step say so", () => {
  assert.ok(codes({ spans: [root("a", { "branch.passed": 0 })] }).includes("no_step"));
  assert.deepEqual(codes({ spans: [] }), ["key_not_seen", "key_not_seen", "key_not_seen"]);
});

test("counts that do not add up are a warning: two keys may be the wrong way round", () => {
  const spans = [root("a", { "branch.seen": 3, "branch.out": 8, "branch.passed": 0 })];
  assert.ok(codes({ spans, toolCalls: new Map([["a", 1]]) }).includes("counts_disagree"));
});

test("a position that the trace does not settle is a warning", () => {
  const spans = [root("a", { "branch.seen": 8, "branch.out": 3, "branch.passed": 0 })];
  assert.deepEqual(codes({ spans }), ["tool_not_called"]);
  assert.deepEqual(codes({ spans, toolCalls: new Map([["a", 3]]) }), ["tool_called_often"]);
  assert.deepEqual(codes({ spans }, { ...MAPPING, afterTool: null }), ["no_position"]);
});

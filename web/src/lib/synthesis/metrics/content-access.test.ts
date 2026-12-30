import assert from "node:assert/strict";
import { test } from "node:test";
import { parseQuery, type Query } from "@/lib/contracts/query";
import { capturedRead } from "./content-access";

const query = (raw: object): Query => {
  const parsed = parseQuery({ version: 1, ...raw });
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.query;
};
const measures = [{ measure: "trace_count", aggregation: "count" }];
const funnel = (path: string) =>
  query({
    kind: "funnel",
    steps: [
      { name: "One", condition: { type: "attribute", path, op: "exists" } },
      { name: "Two", condition: { type: "no_error" } },
    ],
  });

test("a funnel step on a span attribute and the names of the intents can give captured text", () => {
  assert.equal(capturedRead(funnel("attributes.user_prompt")), "attributes['user_prompt']");
  assert.ok(capturedRead(query({ kind: "step_flow", node: "tool", start: "intent" })));
  assert.ok(capturedRead(query({ kind: "clusters", view: "asks" })));
});

test("every other query gives none", () => {
  for (const [name, read] of [
    ["metric", query({ kind: "metric", measures, dimensions: [{ property: "plan" }] })],
    ["funnel on a trace field", funnel("duration_ms")],
    ["step flow of agents", query({ kind: "step_flow", node: "tool", start: "agent" })],
    ["flow", query({ kind: "flow", node: "tool" })],
    ["geography", query({ kind: "geography", measures })],
  ] as const)
    assert.equal(capturedRead(read), null, name);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseQuery, type Query } from "@/lib/contracts/query";
import { capturedRead } from "./content-access";

const query = (raw: object): Query => {
  const parsed = parseQuery({ version: 1, ...raw });
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.query;
};
const metric = (more: object = {}) =>
  query({
    kind: "metric",
    measures: [{ measure: "trace_count", aggregation: "count" }],
    dimensions: [],
    ...more,
  });
const funnel = (path: string, more: object = {}) =>
  query({
    kind: "funnel",
    steps: [
      { name: "One", condition: { type: "attribute", path, op: "exists" } },
      { name: "Two", condition: { type: "no_error" } },
    ],
    ...more,
  });

test("a query that tests, groups by or names captured text reads it", () => {
  for (const [name, read] of [
    ["filter", metric({ filters: { properties: { user_prompt: ["a"] } } })],
    ["filter in and", metric({ filters: { and: [{ properties: { user_prompt: ["a"] } }] } })],
    ["filter without", metric({ filters: { withoutProperties: ["user_prompt"] } })],
    ["dimension", metric({ dimensions: [{ property: "user_prompt" }] })],
    ["group", funnel("duration_ms", { groupBy: { property: "user_prompt" } })],
    ["funnel step", funnel("attributes.gen_ai.input.messages")],
    ["step flow of intents", query({ kind: "step_flow", node: "tool", start: "intent" })],
    ["clusters", query({ kind: "clusters", view: "asks" })],
  ] as const)
    assert.notEqual(capturedRead(read), null, name);
  assert.notEqual(
    capturedRead(metric(), { properties: { user_prompt: ["a"] } }),
    null,
    "page filter",
  );
});

test("every other query reads no captured text", () => {
  for (const [name, read] of [
    ["plain", metric()],
    ["own property", metric({ filters: { properties: { plan: ["pro"] } } })],
    ["own dimension", metric({ dimensions: [{ property: "plan" }] })],
    ["funnel on a tool name", funnel("attributes.gen_ai.tool.name")],
    ["funnel on a trace field", funnel("duration_ms")],
    ["step flow of agents", query({ kind: "step_flow", node: "tool", start: "agent" })],
    ["flow", query({ kind: "flow", node: "tool" })],
    [
      "geography",
      query({
        kind: "geography",
        measures: [{ measure: "trace_count", aggregation: "count" }],
      }),
    ],
  ] as const)
    assert.equal(capturedRead(read, { properties: { plan: ["pro"] } }), null, name);
});

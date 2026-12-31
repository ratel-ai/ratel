import assert from "node:assert/strict";
import { test } from "node:test";
import { parseQuery, type Query } from "@/lib/contracts/query";
import { contentProblem } from "./content-access";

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

test("a funnel step reads a safe key and an indexed key, and no other", () => {
  const problem = (path: string) => contentProblem(funnel(path), ["app.plan"]);
  assert.equal(problem("attributes.gen_ai.tool.name"), null);
  assert.equal(problem("attributes.app.plan"), null);
  assert.equal(problem("duration_ms"), null);
  for (const key of ["app.team", "gen_ai.input.messages"]) {
    const refused = problem(`attributes.${key}`);
    assert.equal(refused?.code, "no_content_access");
    assert.ok(refused?.message.includes(key));
  }
});

test("the names of the intents need content access, and every other query needs none", () => {
  const start = (from: string) => query({ kind: "step_flow", node: "tool", start: from });
  assert.ok(contentProblem(start("intent"), []));
  assert.ok(contentProblem(query({ kind: "clusters", view: "asks" }), []));
  for (const [name, read] of [
    ["metric", query({ kind: "metric", measures, dimensions: [{ property: "plan" }] })],
    ["step flow of agents", start("agent")],
    ["flow", query({ kind: "flow", node: "tool" })],
    ["geography", query({ kind: "geography", measures })],
  ] as const)
    assert.equal(contentProblem(read, []), null, name);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  carriedHref,
  keepsSource,
  parseSourceParam,
  sourceParamOf,
  sourceViewHrefs,
  withSourceParam,
} from "@/lib/views/sources/param";

const ROOT = "/project/p1";

test("the source parameter names an agent or an MCP server", () => {
  assert.deepEqual(parseSourceParam("agent:planner"), { agentKey: "planner" });
  assert.deepEqual(parseSourceParam("mcp:ratel-mcp"), { mcpServer: "ratel-mcp" });
  assert.deepEqual(
    parseSourceParam("agent:a:b"),
    { agentKey: "a:b" },
    "only the first colon splits",
  );
  assert.deepEqual(
    parseSourceParam(["mcp:x", "agent:y"]),
    { mcpServer: "x" },
    "the first value wins",
  );
});

test("anything else reads as the whole project", () => {
  for (const value of [undefined, "", "agent:", "mcp:", "planner", "tool:x", []])
    assert.equal(parseSourceParam(value), undefined, String(value));
});

test("a filter writes back as the parameter it was read from", () => {
  assert.equal(sourceParamOf({ agentKey: "planner" }), "agent:planner");
  assert.equal(sourceParamOf({ mcpServer: "ratel-mcp" }), "mcp:ratel-mcp");
  assert.equal(sourceParamOf(undefined), null);
});

test("Health, Tasks and Intents keep the source; other pages do not", () => {
  for (const path of ["health", "tasks", "tasks/t1", "intents", "intents/flows"])
    assert.equal(keepsSource(`${ROOT}/${path}`), true, path);
  for (const path of ["", "traces", "agents", "health/self-corrections", "healthz", "catalogs"])
    assert.equal(keepsSource(`${ROOT}/${path}`), false, path);
});

test("a link to one of the three pages carries the source, kept beside its own query", () => {
  assert.equal(
    withSourceParam(`${ROOT}/health`, "agent:planner"),
    `${ROOT}/health?source=agent%3Aplanner`,
  );
  assert.equal(
    withSourceParam(`${ROOT}/tasks?view=steps`, "mcp:x"),
    `${ROOT}/tasks?view=steps&source=mcp%3Ax`,
  );
  assert.equal(withSourceParam(`${ROOT}/traces`, "mcp:x"), `${ROOT}/traces`);
  assert.equal(withSourceParam(`${ROOT}/health`, null), `${ROOT}/health`);
});

test("a link from one of the three pages carries its source to another of them, and only then", () => {
  const source = "?source=agent%3Aplanner&days=30";
  assert.equal(
    carriedHref(`${ROOT}/intents`, `${ROOT}/health`, source),
    `${ROOT}/intents?source=agent%3Aplanner`,
  );
  assert.equal(carriedHref(`${ROOT}/traces`, `${ROOT}/health`, source), `${ROOT}/traces`);
  assert.equal(carriedHref(`${ROOT}/intents`, `${ROOT}/traces`, source), `${ROOT}/intents`);
  assert.equal(carriedHref(`${ROOT}/intents`, `${ROOT}/health`, "?days=30"), `${ROOT}/intents`);
  assert.equal(carriedHref(`${ROOT}/tasks`, `${ROOT}/health`, "?source=bogus"), `${ROOT}/tasks`);
});

test("an agent's and an MCP server's pages link to the three pages for them", () => {
  assert.deepEqual(sourceViewHrefs("p1", { mcpServer: "ratel-mcp" }), {
    health: `${ROOT}/health?source=mcp%3Aratel-mcp`,
    tasks: `${ROOT}/tasks?source=mcp%3Aratel-mcp`,
    intents: `${ROOT}/intents?source=mcp%3Aratel-mcp`,
  });
});

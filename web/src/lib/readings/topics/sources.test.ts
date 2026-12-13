import assert from "node:assert/strict";
import { test } from "node:test";
import { insightsForSource, sourceKeyOf, turnSourceKeys } from "@/lib/readings/topics/sources";
import type { TopicInsights } from "@/lib/readings/topics/types";

test("a source reads under one key: its agent, its MCP server, or both", () => {
  assert.equal(sourceKeyOf(undefined), null);
  assert.equal(sourceKeyOf({}), null);
  assert.equal(sourceKeyOf({ agentKey: "planner" }), "agent:planner");
  assert.equal(sourceKeyOf({ mcpServer: "ratel" }), "mcp:ratel");
  assert.equal(sourceKeyOf({ agentKey: "planner", mcpServer: "ratel" }), "agent:planner|mcp:ratel");
});

test("a turn is read under each of its keys", () => {
  assert.deepEqual(turnSourceKeys({}), []);
  assert.deepEqual(turnSourceKeys({ agentKey: "planner" }), ["agent:planner"]);
  assert.deepEqual(turnSourceKeys({ agentKey: "planner", mcpServer: "ratel" }), [
    "agent:planner",
    "mcp:ratel",
    "agent:planner|mcp:ratel",
  ]);
});

test("the reading of a source is its stored one, of no turns when it has none, and the project's without one", () => {
  const empty = insightsForSource(reading(), { agentKey: "nobody" });
  const stored = { ...reading(), turns: 3 };
  const project = { ...reading(), turns: 9, bySource: { "agent:planner": stored } };

  assert.equal(insightsForSource(project, undefined), project);
  assert.equal(insightsForSource(project, { agentKey: "planner" }), stored);
  assert.equal(empty.turns, 0);
  assert.deepEqual(empty.topics, []);
});

function reading(): TopicInsights {
  return {
    version: 1,
    windowDays: 30,
    windowStart: "2026-09-01T00:00:00.000Z",
    windowEnd: "2026-10-01T00:00:00.000Z",
    readFrom: "2026-09-01T00:00:00.000Z",
    capped: false,
    turns: 0,
    sources: { user: 0, prompt: 0, search: 0, none: 0 },
    verdicts: { topic: 0, retry: 0, none: 0, no_ask: 0 },
    sentimentMeasured: 0,
    naming: "words",
    placement: "none",
    namingHash: null,
    topics: [],
    unplaced: { turns: 0, answered: 0 },
    tools: [],
    flows: null,
    flowsBlocked: null,
  };
}

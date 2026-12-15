// First: lets node load the components' stylesheet imports, and gives the router contexts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { consoleWidgetBody } from "@/components/console/home/focused/console-widget-bodies";
import type { WidgetData } from "@/components/console/home/focused/widget-bodies";
import { IsoMap } from "@/components/console/topology/iso/IsoMap";
import { PROJECT_ID, render, visibleText } from "@/lib/views/tasks/test-support";
import { findDsViolations } from "../../../../eslint-rules/ds-tokens.mjs";
import type { Topology, TopologyNode } from "./topology";

const node = (
  id: string,
  kind: TopologyNode["kind"],
  name: string,
  count: number,
  extra: Partial<TopologyNode> = {},
): TopologyNode => ({
  id,
  kind,
  key: id.split(":")[1] ?? "",
  name,
  count,
  errorRate: 0,
  failing: false,
  unhealthy: false,
  repo: null,
  costUsd: null,
  p95Ms: null,
  evals: null,
  ...extra,
});

const GRAPH: Topology = {
  nodes: [
    node("agent:planner", "agent", "Project agent", 1270, {
      repo: "acme/app",
      errorRate: 0.021,
      costUsd: 48.2,
      p95Ms: 14_200,
      evals: { correct: 0.88, cases: 35 },
    }),
    node("workflow:nightly", "workflow", "draft_fix", 25, {
      repo: "acme/app",
      errorRate: 0.16,
      failing: true,
      unhealthy: true,
      p95Ms: 41_700,
    }),
    node("mcp:board", "mcp", "Ratel MCP", 1311, { repo: "acme/app", p95Ms: 320 }),
    node("llm:anthropic", "llm", "Anthropic API", 415, { costUsd: 31.6 }),
    node("client:codex", "client", "codex-mcp-client", 84),
  ],
  edges: [
    { kind: "call", from: "agent:planner", to: "mcp:board", count: 825, errors: 3 },
    { kind: "llm", from: "workflow:nightly", to: "llm:anthropic", count: 25, errors: 1 },
    { kind: "client", from: "client:codex", to: "mcp:board", count: 84, errors: 0 },
  ],
  omitted: { agents: 3, servers: 0, providers: 1, clients: 0, atLeast: false },
};

const map = (graph: Topology, linked = true) =>
  render(
    createElement(IsoMap, {
      projectId: PROJECT_ID,
      graph,
      range: "30d",
      linked,
      empty: { window: 30, tracesSeen: "in_window" },
    }),
  );

test("cards, plates and legend say what each system does, in design-system tokens", () => {
  const html = map(GRAPH);
  const text = visibleText(html);
  for (const words of [
    "Project agent 1,270 runs 2.1% $48.20 14.2s 88% · 35",
    "draft_fix 25 runs 16% — 41.7s No evals",
    "Ratel MCP 1,311 calls 0% — 320ms No evals",
    "codex-mcp-client 84 calls",
    "repo: acme/app",
    "3 systems",
    "Unlinked",
    "External MCP clients",
    "1 client",
    "Last 30 days",
    "Agent Workflow Task MCP server LLM provider MCP client",
    "failures $ cost / 30d p95 time evals: % correct · cases healthy watch failing",
    "Not drawn: 3 agents and 1 LLM provider with less traffic.",
    "Agent Project agent: 1,270 runs, 2.1% with an error",
    "Project agent calls Ratel MCP: 825 calls, 3 errors",
    "codex-mcp-client calls Ratel MCP: 84 calls, 0 errors",
  ])
    assert.ok(text.includes(words), words);
  assert.ok(html.includes('placeholder="Find in diagram…"'), "the search box");
  assert.ok(html.includes('data-iso-card="workflow"'), "the unhealthy workflow has a card");
  assert.ok(html.includes("data-iso-ring"), "an unhealthy tile wears its ring");
  const violations = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => findDsViolations(m[1]));
  assert.deepEqual(violations, []);
});

test("agents and workflows open their agent page, servers theirs, in the 30-day window", () => {
  const hrefs = [...map(GRAPH).matchAll(/href="([^"]+)"/g)].map((match) => match[1]).sort();
  const root = `/project/${PROJECT_ID}`;
  assert.deepEqual(
    hrefs,
    [
      `${root}/agents/planner?range=30d`,
      `${root}/agents/nightly?range=30d`,
      `${root}/mcp/board?range=30d`,
      `${root}/agents?range=30d`,
      `${root}/mcp?range=30d`,
    ].sort(),
  );
  assert.ok(!map(GRAPH, false).includes("href="), "with the pages off, nothing is a link");
});

test("an empty map keeps its designed state", () => {
  const text = visibleText(map({ ...GRAPH, nodes: [], edges: [] }));
  assert.ok(text.includes("No agents or MCP servers in this window"));
});

test("the isometricMap switch picks the map the widget draws", () => {
  const data = (isometricMap: boolean): WidgetData => ({
    project: { id: PROJECT_ID, name: "Support bot", slug: "support-bot", isDemo: false },
    root: `/project/${PROJECT_ID}`,
    window: 30,
    rangeParam: "30d",
    lastEventAt: null,
    telemetryRead: true,
    hasTelemetry: true,
    tracesSeen: "in_window",
    isometricMap,
    topology: GRAPH,
  });
  const on = render(consoleWidgetBody("topology", data(true), true) as never);
  const off = render(consoleWidgetBody("topology", data(false), true) as never);
  assert.ok(on.includes('data-topology="isometric"'));
  assert.ok(!off.includes('data-topology="isometric"'));
  assert.ok(off.includes('data-topology=""'), "off: the flat map");
});

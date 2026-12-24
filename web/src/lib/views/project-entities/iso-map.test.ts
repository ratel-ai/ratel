// First: lets node load the components' stylesheet imports, and gives the router contexts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { type WidgetData, widgetBody } from "@/components/console/home/focused/widget-bodies";
import { cardLinks, IsoMap } from "@/components/console/topology/iso/IsoMap";
import { SystemCard } from "@/components/console/topology/iso/MapCards";
import type { TracesSeen } from "@/lib/views/home/focused-load";
import { PROJECT_ID, render, visibleText } from "@/lib/views/tasks/test-support";
import { findDsViolations } from "../../../../eslint-rules/ds-tokens.mjs";
import { systemsMap } from "./iso/model";
import { planOf, readingOrder } from "./iso/plan";
import { accessibleName } from "./iso/words";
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
    node("workflow:nightly", "workflow", "note_writer", 25, {
      repo: "acme/app",
      errorRate: 0.16,
      failing: true,
      unhealthy: true,
      p95Ms: 41_700,
    }),
    node("mcp:board", "mcp", "Orders MCP", 1311, { repo: "acme/app", p95Ms: 320 }),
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

const map = (graph: Topology, linked = true, tracesSeen: TracesSeen | null = "in_window") =>
  render(
    createElement(IsoMap, {
      projectId: PROJECT_ID,
      graph,
      range: "30d",
      linked,
      empty: { window: 30, tracesSeen },
    }),
  );

test("the names say what each system does, and the list says all of it, in design-system tokens", () => {
  const systems = systemsMap(GRAPH);
  const names = readingOrder(planOf(systems)).map((id) => accessibleName(systems.system(id)!));
  assert.deepEqual(names, [
    "codex-mcp-client, 84 calls",
    "Project agent, 1,270 runs",
    "Orders MCP, 1,311 calls",
    "note_writer, 16% failed, needs a look",
    "Anthropic API, 415 calls",
  ]);
  const html = map(GRAPH);
  const text = visibleText(html);
  for (const words of [
    "Last 30 days",
    "Agent Workflow MCP server LLM provider MCP client Needs a look More calls",
    "Not drawn: 3 agents and 1 LLM provider with less traffic.",
    "Agent Project agent: 1,270 runs, 2.1% with an error",
    "Project agent calls Orders MCP: 825 calls, 3 errors",
    "codex-mcp-client calls Orders MCP: 84 calls, 0 errors",
  ])
    assert.ok(text.includes(words), words);
  assert.ok(html.includes('placeholder="Find a system"'), "the search box");
  const violations = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => findDsViolations(m[1]));
  assert.deepEqual(violations, []);
});

test("the open card has the facts, the reason and the link; a card under the pointer has no link", () => {
  const system = systemsMap(GRAPH).system("workflow:nightly")!;
  const link = cardLinks(PROJECT_ID, GRAPH, "30d")[system.id];
  const card = (kept: boolean) =>
    render(createElement(SystemCard, { system, link: kept ? link : undefined, kept }));
  assert.equal(
    visibleText(card(true)).trim(),
    "note_writer 25 runs 16% of 25 runs failed. The line is 5%. Failures 16% Cost – p95 time 41.7s Evals – Open agent",
  );
  assert.ok(!card(false).includes("href="));
});

test("a system opens its page and +N more the list, in the 30-day window", () => {
  const root = `/project/${PROJECT_ID}`;
  const quiet = Array.from({ length: 8 }, (_, at) =>
    node(`agent:quiet_${at}`, "agent", `quiet_${at}`, 1, { repo: "acme/app" }),
  );
  const graph = { ...GRAPH, nodes: [...GRAPH.nodes, ...quiet] };
  const more = systemsMap(graph).systems.find((system) => system.folded)!;
  const links = cardLinks(PROJECT_ID, graph, "30d");
  assert.deepEqual(
    [links["agent:planner"], links["workflow:nightly"], links["mcp:board"], links[more.id]],
    [
      { href: `${root}/agents/planner?range=30d`, label: "Open agent" },
      { href: `${root}/agents/nightly?range=30d`, label: "Open agent" },
      { href: `${root}/mcp/board?range=30d`, label: "Open server" },
      { href: `${root}/agents?range=30d`, label: "See all agents" },
    ],
  );
  assert.equal(links["llm:anthropic"], undefined);
  assert.equal(links["client:codex"], undefined);
  const hrefs = (linked: boolean) =>
    [...map(GRAPH, linked).matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(hrefs(true), [`${root}/agents?range=30d`, `${root}/mcp?range=30d`]);
  assert.deepEqual(hrefs(false), [], "with the pages off, nothing is a link");
});

test("the list says who hands work to whom, and a cut read makes the rest a lower bound", () => {
  const text = visibleText(
    map({
      ...GRAPH,
      edges: [
        { kind: "handoff", from: "agent:planner", to: "workflow:nightly", count: 4, errors: null },
      ],
      omitted: { agents: 3, servers: 1, providers: 0, clients: 0, atLeast: true },
    }),
  );
  assert.ok(text.includes("Project agent hands work to note_writer: 4 handoffs"));
  assert.ok(text.includes("Not drawn: at least 3 agents and 1 MCP server with less traffic."));
});

test("a map with no agent has no link to the agents", () => {
  const servers = GRAPH.nodes.filter(({ kind }) => kind === "mcp");
  const text = visibleText(map({ ...GRAPH, nodes: servers, edges: [] }));
  assert.doesNotMatch(text, /See all agents/);
  assert.match(text, /See all MCP servers/);
});

test("an empty map says what is missing, with a still drawing that is hidden from a screen reader", () => {
  const empty = (seen: TracesSeen | null) => map({ ...GRAPH, nodes: [], edges: [] }, true, seen);
  for (const seen of ["in_window", null] as const)
    assert.match(
      visibleText(empty(seen)),
      /No agents or MCP servers in this window.*gen_ai\.agent\.name.*Set up tracing/,
    );
  assert.match(visibleText(empty("before")), /No traces in the last 30 days.*Set up tracing/);
  const none = empty("none");
  assert.match(visibleText(none), /No traces yet.*Send traces.*Set up tracing/);
  assert.match(none, /aria-hidden="true"[^>]*><svg[^>]*data-topology-ghost/);
  assert.doesNotMatch(none, /<text|animate-/);
});

test("the map widget of the Overview is the isometric map", () => {
  const data: WidgetData = {
    project: { id: PROJECT_ID, name: "Support bot", slug: "support-bot", isDemo: false },
    root: `/project/${PROJECT_ID}`,
    window: 30,
    rangeParam: "30d",
    lastEventAt: null,
    telemetryRead: true,
    hasTelemetry: true,
    tracesSeen: "in_window",
    topology: GRAPH,
  };
  const html = render(widgetBody("topology", data, true) as never);
  assert.ok(html.includes('data-topology="isometric"'));
});

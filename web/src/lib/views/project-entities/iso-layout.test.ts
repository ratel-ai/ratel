import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cardFacts,
  DOT_CAP,
  dotCounts,
  EDGE_WIDTH,
  edgeWidth,
  ISO,
  isoScene,
  isoWorld,
  matchTiles,
  pointAt,
} from "./iso-layout";
import type { Topology, TopologyEdge, TopologyNode } from "./topology";

const node = (
  id: string,
  kind: TopologyNode["kind"],
  count: number,
  extra: Partial<TopologyNode> = {},
): TopologyNode => ({
  id,
  kind,
  key: id.split(":")[1] ?? id,
  name: id.split(":")[1] ?? id,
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

const edge = (
  from: string,
  to: string,
  count: number,
  kind: TopologyEdge["kind"] = "call",
): TopologyEdge => ({ kind, from, to, count, errors: kind === "handoff" ? null : 0 });

const NONE = { agents: 0, servers: 0, providers: 0, clients: 0, atLeast: false };

const GRAPH: Topology = {
  nodes: [
    node("project", "project", 40),
    node("agent:planner", "agent", 1270, { repo: "acme/app", unhealthy: true }),
    node("agent:writer", "agent", 300, { repo: "acme/app" }),
    node("workflow:nightly", "workflow", 50, { repo: "acme/jobs" }),
    node("mcp:board", "mcp", 900, { repo: "acme/app" }),
    node("mcp:github", "mcp", 84),
    node("llm:anthropic", "llm", 415),
    node("client:codex", "client", 267),
    node("client:claude-code", "client", 217),
    node("client:tiny", "client", 2),
  ],
  edges: [
    edge("agent:planner", "agent:writer", 40, "handoff"),
    edge("agent:planner", "mcp:board", 825),
    edge("agent:writer", "mcp:github", 84),
    edge("agent:writer", "llm:anthropic", 300, "llm"),
    edge("workflow:nightly", "llm:anthropic", 50, "llm"),
    edge("client:codex", "mcp:board", 267, "client"),
    edge("client:claude-code", "mcp:board", 217, "client"),
    edge("client:tiny", "mcp:board", 2, "client"),
  ],
  omitted: NONE,
};

test("one plate per repository, then Unlinked; MCP clients on their own plate", () => {
  const world = isoWorld(GRAPH);
  assert.deepEqual(
    world.plates.map((plate) => [plate.kind, plate.repo, plate.systems]),
    [
      ["clients", null, 3],
      ["repo", "acme/app", 3],
      ["repo", "acme/jobs", 1],
      ["unlinked", null, 3],
    ],
  );
  const plateOf = (id: string) =>
    world.plates.find((plate) => plate.id === world.tiles.find((t) => t.id === id)?.plate)?.kind;
  assert.equal(plateOf("llm:anthropic"), "unlinked");
  assert.equal(plateOf("project"), "unlinked");
  assert.equal(plateOf("mcp:github"), "unlinked");
  assert.equal(plateOf("client:tiny"), "clients");
});

test("the same graph in another order gives the same layout", () => {
  const reversed = {
    ...GRAPH,
    nodes: [...GRAPH.nodes].reverse(),
    edges: [...GRAPH.edges].reverse(),
  };
  assert.deepEqual(isoWorld(reversed), isoWorld(GRAPH));
  assert.deepEqual(isoScene(isoWorld(reversed), "iso"), isoScene(isoWorld(GRAPH), "iso"));
});

test("a caller stands left of what it calls, on its plate", () => {
  const world = isoWorld(GRAPH);
  const at = (id: string) => world.tiles.find((tile) => tile.id === id)!;
  assert.ok(at("agent:planner").x < at("agent:writer").x, "a handoff moves one column on");
  assert.ok(at("agent:writer").x < at("mcp:board").x, "servers after the agents");
});

test("every node is drawn once, on its own plate and cell; a small client still has its line", () => {
  const world = isoWorld(GRAPH);
  assert.deepEqual(world.tiles.map((tile) => tile.id).sort(), GRAPH.nodes.map((n) => n.id).sort());
  assertTilesOnPlates(world);
  const tiny = world.edges.find((each) => each.from === "client:tiny");
  assert.ok(tiny && tiny.count === 2 && tiny.width >= EDGE_WIDTH.min);
});

test("a full plate keeps its busiest systems and one +N more tile that takes their lines", () => {
  const agents = Array.from({ length: 20 }, (_, i) =>
    node(`agent:a${String(i).padStart(2, "0")}`, "agent", 1000 - i, { repo: "acme/big" }),
  );
  const graph: Topology = {
    nodes: [...agents, node("llm:openai", "llm", 500)],
    edges: [
      edge("agent:a18", "llm:openai", 30, "llm"),
      edge("agent:a19", "llm:openai", 20, "llm"),
      edge("agent:a00", "llm:openai", 10, "llm"),
    ],
    omitted: NONE,
  };
  const world = isoWorld(graph);
  const big = world.plates.find((plate) => plate.repo === "acme/big")!;
  const onBig = world.tiles.filter((tile) => tile.plate === big.id);
  assert.equal(onBig.length, ISO.perPlate);
  assert.equal(big.systems, 20);
  const more = onBig.find((tile) => tile.more !== null)!;
  assert.equal(more.more?.count, 20 - (ISO.perPlate - 1));
  assert.ok(!onBig.some((tile) => tile.id === "agent:a19"), "the quietest go first");
  assert.deepEqual(
    world.edges.map((each) => [each.from, each.to, each.count]).sort(),
    [
      ["agent:a00", "llm:openai", 10],
      [more.id, "llm:openai", 50],
    ].sort(),
  );
  assertTilesOnPlates(world);
});

test("a line's width grows with the square root of its volume, from 1px to 12px", () => {
  assert.equal(edgeWidth(100, 100), EDGE_WIDTH.max);
  assert.equal(edgeWidth(0, 100), EDGE_WIDTH.min);
  assert.ok(edgeWidth(1, 10_000) >= EDGE_WIDTH.min);
  const quarter = edgeWidth(25, 100) - EDGE_WIDTH.min;
  assert.ok(Math.abs(quarter - (EDGE_WIDTH.max - EDGE_WIDTH.min) / 2) < 1e-9);
});

test("the cards of a small map do not overlap each other, in both views", () => {
  for (const view of ["iso", "flat"] as const) {
    const scene = isoScene(isoWorld(GRAPH), view);
    for (const [i, a] of scene.cards.entries())
      for (const b of scene.cards.slice(i + 1))
        assert.ok(!overlaps(a, b), `${view}: ${a.id} and ${b.id}`);
    for (const card of scene.cards)
      assert.ok(inside(card, scene.bounds), `${view}: ${card.id} in bounds`);
  }
});

test("2D draws the same layout from above: same tiles, other points", () => {
  const world = isoWorld(GRAPH);
  const iso = isoScene(world, "iso");
  const flat = isoScene(world, "flat");
  assert.deepEqual(
    iso.tiles.map((tile) => tile.id),
    flat.tiles.map((tile) => tile.id),
  );
  assert.notDeepEqual(iso.tiles[0]?.center, flat.tiles[0]?.center);
});

test("an edge's samples run from its caller to its callee", () => {
  const scene = isoScene(isoWorld(GRAPH), "iso");
  const line = scene.edges.find(
    (each) => each.from === "agent:planner" && each.to === "mcp:board",
  )!;
  const from = scene.tiles.find((tile) => tile.id === "agent:planner")!.center;
  const to = scene.tiles.find((tile) => tile.id === "mcp:board")!.center;
  assert.deepEqual(pointAt(line, 0), from);
  const end = pointAt(line, line.length);
  assert.ok(Math.hypot(end.x - to.x, end.y - to.y) < 0.01);
});

test("dots follow volume and never pass the cap", () => {
  const counts = dotCounts([1000, 100, 2]);
  assert.ok(counts[0]! > counts[1]! && counts[1]! >= counts[2]!);
  assert.ok(counts.every((n) => n >= 1));
  const many = dotCounts(Array.from({ length: 300 }, (_, i) => i + 1));
  assert.ok(many.reduce((sum, n) => sum + n, 0) <= DOT_CAP);
  assert.equal(dotCounts([]).length, 0);
});

test("a card says failures, cost, p95 and evals, each with its tone", () => {
  const facts = cardFacts(
    node("agent:a", "agent", 1270, {
      errorRate: 0.16,
      costUsd: 12.4,
      p95Ms: 41_700,
      evals: { correct: 0.88, cases: 35 },
    }),
  );
  assert.equal(facts.volume, "1,270 runs");
  assert.deepEqual(facts.chips, [
    { kind: "failures", text: "16%", tone: "failing" },
    { kind: "cost", text: "$12.40", tone: "plain" },
    { kind: "p95", text: "41.7s", tone: "failing" },
    { kind: "evals", text: "88% · 35", tone: "watch" },
  ]);
  const bare = cardFacts(node("mcp:b", "mcp", 1, { p95Ms: 320 }));
  assert.equal(bare.volume, "1 call");
  assert.deepEqual(
    bare.chips.map((chip) => [chip.text, chip.tone]),
    [
      ["0%", "ok"],
      ["—", "none"],
      ["320ms", "ok"],
      ["No evals", "none"],
    ],
  );
  assert.deepEqual(
    cardFacts(node("client:c", "client", 84)).chips,
    [],
    "a client: name and volume",
  );
});

test("find matches names, whatever the case", () => {
  const world = isoWorld(GRAPH);
  assert.deepEqual(matchTiles(world, "CLAUDE").sort(), ["client:claude-code"]);
  assert.deepEqual(matchTiles(world, "  "), []);
});

// — Helpers ——————————————————————————————————————————————————————————————————

function assertTilesOnPlates(world: ReturnType<typeof isoWorld>) {
  for (const [i, a] of world.plates.entries())
    for (const b of world.plates.slice(i + 1))
      assert.ok(
        a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.d <= b.y || b.y + b.d <= a.y,
        `${a.id} and ${b.id} do not overlap`,
      );
  const cells = new Set<string>();
  for (const tile of world.tiles) {
    const plate = world.plates.find((each) => each.id === tile.plate);
    assert.ok(plate, `${tile.id} has a plate`);
    const half = ISO.tile / 2;
    assert.ok(
      tile.x - half >= plate.x &&
        tile.x + half <= plate.x + plate.w &&
        tile.y - half >= plate.y &&
        tile.y + half <= plate.y + plate.d,
      `${tile.id} is on its plate`,
    );
    const cell = `${tile.x},${tile.y}`;
    assert.ok(!cells.has(cell), `${tile.id} has a cell of its own`);
    cells.add(cell);
  }
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function inside(a: Rect, b: Rect): boolean {
  return (
    a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height
  );
}

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_TOPOLOGY_AGENTS,
  MAX_TOPOLOGY_SERVERS,
  type Topology,
  topologyModel,
} from "./topology";
import {
  edgeView,
  MAX_ALERT_EDGES,
  type PlacedEdge,
  TOPOLOGY_BOX,
  TOPOLOGY_LINE_CHARS,
  type TopologyLayout,
  topologyLayout,
} from "./topology-layout";

const agent = (key: string, calls: number) => ({ key, displayName: key, calls, errorRate: 0 });
const server = (key: string, calls: number) => ({
  key,
  role: "consumed" as const,
  displayName: key,
  calls,
  errorRate: 0,
});

function graph(
  agents: string[],
  handoffs: [string, string][],
  servers: string[] = [],
  calls: [string | null, string][] = [],
): Topology {
  return topologyModel({
    agents: agents.map((key, i) => agent(key, 100 - i)),
    handoffs: handoffs.map(([from, to], i) => ({
      from,
      to,
      fromName: from,
      toName: to,
      count: 50 - i,
    })),
    servers: servers.map((key, i) => server(key, 40 - i)),
    calls: calls.map(([by, to], i) => ({ agent: by, server: to, calls: 30 - i, errors: 0 })),
    hidden: new Set(),
    names: new Map(),
  });
}

function assertSound(of: Topology): TopologyLayout {
  const layout = topologyLayout(of);
  assert.equal(layout.nodes.length, of.nodes.length, "every node is placed");
  assert.equal(layout.edges.length, of.edges.length, "every edge is drawn");
  for (const [i, a] of layout.nodes.entries()) {
    assert.ok(a.x >= 0 && a.y >= 0, `${a.id} starts in the map`);
    assert.ok(a.x + a.width <= layout.width && a.y + a.height <= layout.height, `${a.id} ends in`);
    for (const b of layout.nodes.slice(i + 1)) {
      const apart =
        a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y;
      assert.ok(apart, `${a.id} and ${b.id} overlap`);
    }
  }
  for (const edge of layout.edges) assert.doesNotMatch(edge.path, /NaN|undefined/);
  assert.deepEqual(topologyLayout(of), layout, "the same graph draws the same map");
  return layout;
}

const columns = (layout: TopologyLayout) => {
  const xs = [...new Set(layout.nodes.map((node) => node.x))].sort((a, b) => a - b);
  return xs.map((x) => layout.nodes.filter((node) => node.x === x).map((node) => node.id));
};

test("an empty graph is an empty map", () => {
  assert.deepEqual(topologyLayout(graph([], [])), { nodes: [], edges: [], width: 0, height: 0 });
});

test("one agent", () => {
  assert.deepEqual(columns(assertSound(graph(["a"], []))), [["agent:a"]]);
});

test("six agents and three servers: a column per depth, the servers last, an isolated agent kept", () => {
  const layout = assertSound(
    graph(
      ["a", "b", "c", "d", "e", "alone"],
      [
        ["a", "b"],
        ["a", "c"],
        ["b", "d"],
        ["b", "e"],
      ],
      ["s1", "s2", "s3"],
      [
        ["a", "s1"],
        ["d", "s1"],
        ["c", "s2"],
        ["e", "s3"],
      ],
    ),
  );
  assert.deepEqual(columns(layout), [
    ["agent:a", "agent:alone"],
    ["agent:b", "agent:c"],
    ["agent:d", "agent:e"],
    ["mcp:s1", "mcp:s2", "mcp:s3"],
  ]);
});

test("an edge that skips a column crosses it between the boxes", () => {
  const layout = assertSound(graph(["a", "b"], [["a", "b"]], ["s"], [["a", "s"]]));
  const box = layout.nodes.find((node) => node.id === "agent:b");
  const edge = layout.edges.find((each) => each.from === "agent:a" && each.to === "mcp:s");
  assert.ok(box && edge);
  const crossing = [...edge.path.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)]
    .map(([, x, y]) => ({ x: Number(x), y: Number(y) }))
    .filter(({ x }) => x >= box.x && x <= box.x + box.width);
  assert.ok(crossing.length > 0);
  for (const { y } of crossing) assert.ok(y < box.y || y > box.y + box.height, `y ${y} is clear`);
});

test("MCP only: the servers are the one column", () => {
  assert.deepEqual(columns(assertSound(graph([], [], ["s1", "s2"]))), [["mcp:s1", "mcp:s2"]]);
});

test("calls with no agent start at the project", () => {
  assert.deepEqual(columns(assertSound(graph([], [], ["s"], [[null, "s"]]))), [
    ["project"],
    ["mcp:s"],
  ]);
});

test("a handoff cycle ends, with every edge drawn", () => {
  const layout = assertSound(
    graph(
      ["a", "b", "c"],
      [
        ["a", "b"],
        ["b", "c"],
        ["c", "a"],
      ],
    ),
  );
  assert.deepEqual(columns(layout), [["agent:a"], ["agent:b"], ["agent:c"]]);
});

test("two agents that hand work to each other", () => {
  assert.equal(
    assertSound(
      graph(
        ["a", "b"],
        [
          ["a", "b"],
          ["b", "a"],
        ],
      ),
    ).edges.length,
    2,
  );
});

test("a capped graph", () => {
  const agents = Array.from({ length: MAX_TOPOLOGY_AGENTS + 4 }, (_, i) => `a${i}`);
  const servers = Array.from({ length: MAX_TOPOLOGY_SERVERS + 4 }, (_, i) => `s${i}`);
  const of = graph(
    agents,
    agents.slice(1).map((key) => ["a0", key]),
    servers,
    servers.map((key) => ["a0", key]),
  );
  assert.deepEqual(of.omitted, { agents: 4, servers: 4, atLeast: false });
  assertSound(of);
});

test("an edge's width follows its count", () => {
  const widths = assertSound(
    graph(
      ["a", "b", "c"],
      [
        ["a", "b"],
        ["a", "c"],
      ],
    ),
  ).edges.map((edge) => edge.width);
  assert.ok(widths[0] > widths[1]);
});

test("a box holds the longest count line and leaves room between boxes for the edge labels", () => {
  // The second line of an agent box, as TopologyMap writes it for a busy, failing agent.
  const longest = "99,999 runs, 100% with an error";
  assert.ok(
    longest.length <= TOPOLOGY_LINE_CHARS,
    `${longest.length} characters fit in ${TOPOLOGY_LINE_CHARS}`,
  );
  // A count label is about 34px wide: two of them must fit side by side in a column gap.
  assert.ok(TOPOLOGY_BOX.columnGap >= 4 * 34, "column gap holds four labels");
  assert.ok(TOPOLOGY_BOX.rowGap >= 32, "row gap holds a label between two boxes");
});

/** Five agents, two handoffs, and every agent calls every one of four servers: the map that was hard to read. */
function busy(errors: (agent: number, server: number) => number = () => 0): Topology {
  const agents = ["claude", "codex", "Explore", "general", "fork"];
  const servers = ["board", "plan", "browser", "slack"];
  return topologyModel({
    agents: agents.map((key, i) => agent(key, 100 - i)),
    handoffs: [
      { from: "claude", to: "Explore", fromName: "claude", toName: "Explore", count: 64 },
      { from: "codex", to: "fork", fromName: "codex", toName: "fork", count: 62 },
    ],
    servers: servers.map((key, i) => server(key, 300 - i)),
    calls: agents.flatMap((by, a) =>
      servers.map((to, s) => ({ agent: by, server: to, calls: 50, errors: errors(a, s) })),
    ),
    hidden: new Set(),
    names: new Map(),
  });
}

const emphasisOf = (layout: TopologyLayout) =>
  layout.edges.map((edge) => `${edge.kind}:${edge.emphasis}`);

test("handoffs are drawn in full, calls are quiet, and only the worst failing calls stay red", () => {
  // Every call fails past 10%; the two worst pairs are claude→board (40) and codex→plan (30).
  const layout = assertSound(
    busy((a, s) => (a === 0 && s === 0 ? 40 : a === 1 && s === 1 ? 30 : 8)),
  );
  assert.ok(
    layout.edges.filter((edge) => edge.kind === "handoff").every((e) => e.emphasis === "handoff"),
  );
  const alerts = layout.edges.filter((edge) => edge.emphasis === "alert");
  assert.equal(alerts.length, MAX_ALERT_EDGES);
  assert.deepEqual(alerts.map((edge) => `${edge.fromName}→${edge.toName}`).sort(), [
    "claude→board",
    "codex→plan",
  ]);
  assert.ok(emphasisOf(layout).filter((e) => e === "call:quiet").length >= 18);
});

test("a call under 10% errors is never an alert", () => {
  const layout = topologyLayout(busy(() => 4));
  assert.ok(layout.edges.every((edge) => edge.emphasis !== "alert"));
});

test("a quiet call is thin, so twenty of them do not make a wall", () => {
  const layout = topologyLayout(busy());
  for (const edge of layout.edges.filter((each) => each.emphasis === "quiet"))
    assert.ok(edge.width <= 1.5, `${edge.fromName}→${edge.toName} is ${edge.width}px`);
});

test("the labels shown without a hover never overlap", () => {
  const layout = topologyLayout(busy((a, s) => (a === s ? 20 : 0)));
  const shown = layout.edges.filter((edge) => edgeView(edge, null).label);
  assert.ok(shown.length >= 2);
  for (const [i, a] of shown.entries())
    for (const b of shown.slice(i + 1))
      assert.ok(
        Math.abs(a.label.x - b.label.x) >= 34 || Math.abs(a.label.y - b.label.y) >= 13,
        `${a.fromName}→${a.toName} and ${b.fromName}→${b.toName} labels apart`,
      );
});

test("a hover brings a node's edges forward, with their counts, and fades the rest", () => {
  const layout = topologyLayout(busy());
  const quiet = layout.edges.find((edge) => edge.emphasis === "quiet") as PlacedEdge;
  const idle = edgeView(quiet, null);
  assert.equal(idle.label, false);
  const mine = edgeView(quiet, quiet.from);
  assert.equal(mine.label, true);
  assert.ok(mine.opacity > idle.opacity);
  const handoff = layout.edges.find((edge) => edge.kind === "handoff") as PlacedEdge;
  const other = edgeView(handoff, quiet.to === handoff.to ? "nobody" : quiet.to);
  assert.equal(other.label, false, "another node's hover hides this label");
  assert.ok(other.opacity < edgeView(handoff, null).opacity);
});

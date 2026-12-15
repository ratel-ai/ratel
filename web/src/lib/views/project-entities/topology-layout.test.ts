import assert from "node:assert/strict";
import { test } from "node:test";
import { nameWidth, roundedPath } from "./map-drawing";
import { type Topology, topologyModel } from "./topology";
import {
  type Box,
  edgeView,
  MAX_ALERT_EDGES,
  type PlacedEdge,
  TOPOLOGY_LINE_CHARS,
  TOPOLOGY_TEXT,
  type TopologyLayout,
  topologyLayout,
  wholeBox,
} from "./topology-layout";
import { flatTopology, MAX_TOPOLOGY_AGENTS, MAX_TOPOLOGY_SERVERS } from "./topology-view";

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
  return flatTopology(
    topologyModel({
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
    }),
  );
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
  for (const edge of layout.edges) assert.doesNotMatch(roundedPath(edge.points), /NaN|undefined/);
  assertNamesFit(layout);
  assertCountsClear(layout);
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
  const crossing = arrowBoxes(edge).filter(({ x, width }) => x < box.x && x + width > box.x);
  assert.equal(crossing.length, 1, "one straight run beside the box");
  assert.ok(!intersects(crossing[0], box));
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
  assert.deepEqual(of.omitted, { agents: 4, servers: 4, providers: 0, clients: 0, atLeast: false });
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

test("a box holds the longest count line", () => {
  // The second line of an agent box, as TopologyMap writes it for a busy, failing agent.
  const longest = "99,999 runs, 100% with an error";
  assert.ok(
    longest.length <= TOPOLOGY_LINE_CHARS,
    `${longest.length} characters fit in ${TOPOLOGY_LINE_CHARS}`,
  );
});

const LONG_NAMES = [
  "Warehouse Restock Priority Candidate Selector",
  "Warehouse Restock Priority Signal Extractor",
  "warehouse_restock_priority_notification_email_writer",
];

test("a long name is on several lines of its box, whole, so two names with one prefix differ", () => {
  const layout = assertSound(graph(["a", ...LONG_NAMES], [["a", LONG_NAMES[0]]], [LONG_NAMES[1]]));
  for (const node of layout.nodes) {
    assert.equal(node.lines.join("").replaceAll(" ", ""), node.name.replaceAll(" ", ""));
    assert.equal(node.shortened, false);
  }
  const [short, long] = [layout.nodes[0], layout.nodes[1]];
  assert.ok(long.height > short.height, "a box is as tall as its name needs");
});

test("a name too long for its box keeps its start and its end", () => {
  const names = ["Selector", "Extractor"].map(
    (end) => `${"Warehouse Restock Priority ".repeat(8)}${end}`,
  );
  const [first, second] = assertSound(graph(names, [])).nodes;
  assert.ok(first.shortened && second.shortened);
  assert.match(first.lines.join(" "), /^Warehouse.*….*Selector$/);
  assert.match(second.lines.join(" "), /^Warehouse.*….*Extractor$/);
  const whole = wholeBox(first);
  assert.equal(
    whole.lines.join(" "),
    names[0],
    "a hover or a focus grows the box to its whole name",
  );
  assert.ok(whole.y >= 0 && (whole.lines.length + 1) * TOPOLOGY_TEXT.line < whole.height);
});

test("no count sits on an arrow, a box or another count, whatever the map", () => {
  const agents = [...LONG_NAMES, ..."abcdefghi"];
  const servers = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", `${LONG_NAMES[2]}_server`];
  assert.equal(agents.length, MAX_TOPOLOGY_AGENTS);
  assert.equal(servers.length, MAX_TOPOLOGY_SERVERS);
  // From a few flows to every pair: fans, several callers, skipped columns and loops.
  for (const step of [1, 2, 3, 5, 7, 11]) {
    const pairs = (to: string[], offset: number) =>
      agents.flatMap((from, i) =>
        to.flatMap((key, j): [string, string][] =>
          from !== key && (i * to.length + j + offset) % step === 0 ? [[from, key]] : [],
        ),
      );
    for (const handoffs of [[], pairs(agents, 0), pairs(agents, 1).slice(0, 9)]) {
      const layout = assertSound(
        topologyModel({
          agents: agents.map((key, i) => agent(key, 100 - i)),
          handoffs: handoffs.map(([from, to], i) => ({
            from,
            to,
            fromName: from,
            toName: to,
            count: 43_474 - i * 300,
          })),
          servers: servers.map((key, i) => server(key, 40 - i)),
          calls: pairs(servers, 0).map(([by, to], i) => ({
            agent: by,
            server: to,
            calls: 1_234_567 - i * 9_000,
            errors: i % 9 === 0 ? 400_000 : 0,
          })),
          hidden: new Set(),
          names: new Map(),
        }),
      );
      assertSendersApart(layout);
    }
  }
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

test("a hover brings a node's edges forward, with their counts, and fades the rest", () => {
  const layout = topologyLayout(busy());
  const quiet = layout.edges.find((edge) => edge.emphasis === "quiet") as PlacedEdge;
  const idle = edgeView(quiet, null);
  assert.equal(idle.label, null);
  const mine = edgeView(quiet, quiet.from);
  assert.ok(mine.label);
  assert.ok(edgeView(quiet, quiet.to).label);
  assert.ok(mine.opacity > idle.opacity);
  const handoff = layout.edges.find((edge) => edge.kind === "handoff") as PlacedEdge;
  const other = edgeView(handoff, quiet.to === handoff.to ? "nobody" : quiet.to);
  assert.equal(other.label, null, "another node's hover hides this label");
  assert.ok(other.opacity < edgeView(handoff, null).opacity);
});

// — Helpers ——————————————————————————————————————————————————————————————————

function assertNamesFit(layout: TopologyLayout) {
  for (const { lines, width, height, id } of layout.nodes) {
    for (const line of lines)
      assert.ok(nameWidth(line) <= width - TOPOLOGY_TEXT.inset - TOPOLOGY_TEXT.end, line);
    assert.ok((lines.length + 1) * TOPOLOGY_TEXT.line < height, `${id} holds its lines`);
  }
}

/** With nothing hovered and with each box hovered: no shown count touches an arrow, a box or another count. */
function assertCountsClear(layout: TopologyLayout) {
  const arrows = layout.edges.flatMap(arrowBoxes);
  for (const arrow of arrows) {
    assert.ok(inside(arrow, layout), "an arrow stays in the map");
    for (const box of layout.nodes) assert.ok(!intersects(arrow, box), `an arrow behind ${box.id}`);
  }
  for (const focus of [null, ...layout.nodes.map((node) => node.id)]) {
    const shown = layout.edges.flatMap((edge) => edgeView(edge, focus).label ?? []);
    shown.forEach((label, index) => {
      assert.ok(inside(label, layout), "a count stays in the map");
      for (const taken of [...arrows, ...layout.nodes, ...shown.slice(index + 1)])
        assert.ok(!intersects(label, taken), `a count with ${focus ?? "nothing"} hovered`);
    });
  }
}

/** Two senders never share a line, but for the last run into a server they both call. */
function assertSendersApart(layout: TopologyLayout) {
  for (const [index, a] of layout.edges.entries())
    for (const b of layout.edges.slice(index + 1)) {
      if (a.from === b.from) continue;
      const runs = a.to === b.to ? (edge: PlacedEdge) => arrowBoxes(edge).slice(0, -1) : arrowBoxes;
      for (const one of runs(a))
        for (const other of runs(b)) {
          const alike = one.width > one.height === other.width > other.height;
          assert.ok(!alike || !intersects(one, other), `${a.from}→${a.to} on ${b.from}→${b.to}`);
        }
    }
}

/** The room each straight part of an arrow takes. */
function arrowBoxes(edge: PlacedEdge): Box[] {
  return edge.points.slice(1).map((to, index) => {
    const from = edge.points[index];
    const flat = from.y === to.y;
    assert.ok(flat !== (from.x === to.x), "an arrow has flat and upright parts only");
    return {
      x: Math.min(from.x, to.x) - (flat ? 0 : edge.width / 2),
      y: Math.min(from.y, to.y) - (flat ? edge.width / 2 : 0),
      width: flat ? Math.abs(from.x - to.x) : edge.width,
      height: flat ? edge.width : Math.abs(from.y - to.y),
    };
  });
}

function inside(box: Box, { width, height }: TopologyLayout): boolean {
  return box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
}

function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

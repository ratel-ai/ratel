import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentStore } from "../agents/ports/store";
import type { McpServerList } from "../mcp-servers/queries";
import {
  MAX_MAP_AGENTS,
  MAX_MAP_SERVERS,
  readTopology,
  type TopologyDeps,
  type TopologyRows,
  topologyModel,
} from "./topology";

const agent = (key: string, calls: number, errorRate = 0) => ({
  key,
  displayName: key,
  calls,
  errorRate,
});
const server = (key: string, calls: number, role: "consumed" | "provided" = "consumed") => ({
  key,
  role,
  displayName: key,
  calls,
  errorRate: 0,
});
const rows = (overrides: Partial<TopologyRows> = {}): TopologyRows => ({
  agents: [],
  handoffs: [],
  servers: [],
  calls: [],
  hidden: new Set(),
  names: new Map(),
  ...overrides,
});

test("no row is an empty graph", () => {
  assert.deepEqual(topologyModel(rows()), {
    nodes: [],
    edges: [],
    omitted: { agents: 0, servers: 0, providers: 0, clients: 0, atLeast: false },
  });
});

test("a node fails past the pill rate, not at it", () => {
  const graph = topologyModel(rows({ agents: [agent("a", 10, 0.1), agent("b", 9, 0.11)] }));
  assert.deepEqual(
    graph.nodes.map((node) => node.failing),
    [false, true],
  );
});

test("both roles of a server are one node, with the busier role's calls", () => {
  const graph = topologyModel(
    rows({ servers: [server("board", 4, "provided"), server("board", 7)] }),
  );
  assert.deepEqual(
    graph.nodes.map(({ id, count }) => ({ id, count })),
    [{ id: "mcp:board", count: 7 }],
  );
});

test("calls with no agent come from one project node", () => {
  const graph = topologyModel(
    rows({
      servers: [server("a", 6), server("b", 4)],
      calls: [
        { agent: null, server: "a", calls: 6, errors: 2 },
        { agent: null, server: "b", calls: 4, errors: 0 },
      ],
    }),
  );
  assert.deepEqual(
    graph.nodes.filter((node) => node.kind === "project").map((node) => [node.count, node.failing]),
    [[10, true]],
  );
  assert.deepEqual(graph.edges, [
    { kind: "call", from: "project", to: "mcp:a", count: 6, errors: 2 },
    { kind: "call", from: "project", to: "mcp:b", count: 4, errors: 0 },
  ]);
});

test("server calls an MCP client made come from the client, not from the project", () => {
  const graph = topologyModel(
    rows({
      servers: [server("a", 10, "provided"), server("b", 3, "provided")],
      calls: [
        { agent: null, server: "a", calls: 10, errors: 3 },
        { agent: null, server: "b", calls: 3, errors: 0 },
      ],
      systems: {
        providers: [],
        providerCalls: [],
        clients: [
          { client: "codex", server: "a", calls: 6, errors: 2 },
          { client: "cursor", server: "a", calls: 1, errors: 0 },
          { client: "codex", server: "b", calls: 3, errors: 0 },
        ],
      },
    }),
  );
  const project = graph.nodes.find((node) => node.kind === "project");
  assert.deepEqual([project?.count, project?.errorRate], [3, 1 / 3]);
  assert.deepEqual(
    graph.edges.map(({ from, to, count, errors }) => `${from} > ${to}: ${count}, ${errors}`),
    [
      "client:codex > mcp:a: 6, 2",
      "client:codex > mcp:b: 3, 0",
      "project > mcp:a: 3, 1",
      "client:cursor > mcp:a: 1, 0",
    ],
  );
});

test("an MCP client's calls that an agent already makes are not drawn twice", () => {
  const graph = topologyModel(
    rows({
      agents: [agent("main", 5)],
      servers: [server("a", 10, "provided")],
      // Eight calls came through the agent; two have no agent: the clients can only have made two.
      calls: [
        { agent: "main", server: "a", calls: 8, errors: 0 },
        { agent: null, server: "a", calls: 2, errors: 0 },
      ],
      systems: {
        providers: [],
        providerCalls: [],
        clients: [
          { client: "codex", server: "a", calls: 6, errors: 2 },
          { client: "cursor", server: "a", calls: 4, errors: 0 },
        ],
      },
    }),
  );
  assert.deepEqual(
    graph.edges.map(({ from, to, count, errors }) => `${from} > ${to}: ${count}, ${errors}`),
    ["agent:main > mcp:a: 8, 0", "client:codex > mcp:a: 1, 0", "client:cursor > mcp:a: 1, 0"],
  );
  assert.deepEqual(
    graph.nodes.filter((node) => node.kind === "client").map((node) => [node.id, node.count]),
    [
      ["client:codex", 1],
      ["client:cursor", 1],
    ],
  );
  // The shares add up to the room exactly, the larger remainders first; no call is made up.
  const shares = (room: number, clients: number[]) =>
    topologyModel(
      rows({
        servers: [server("a", 99, "provided")],
        calls: [{ agent: null, server: "a", calls: room, errors: 0 }],
        systems: {
          providers: [],
          providerCalls: [],
          clients: clients.map((calls, i) => ({ client: `c${i}`, server: "a", calls, errors: 0 })),
        },
      }),
    )
      .edges.filter((edge) => edge.kind === "client")
      .map((edge) => [edge.from, edge.count]);
  assert.deepEqual(shares(2, [1, 1, 1]), [
    ["client:c0", 1],
    ["client:c1", 1],
  ]);
  assert.deepEqual(shares(3, [5, 5]), [
    ["client:c0", 2],
    ["client:c1", 1],
  ]);
  assert.deepEqual(shares(1, [1, 1, 1]), [["client:c0", 1]]);
});

test("an agent seen only at the end of an edge is a node; a hidden one is not", () => {
  const graph = topologyModel(
    rows({
      agents: [agent("secret", 50), agent("main", 5)],
      handoffs: [{ from: "main", to: "sub", fromName: "main", toName: "Sub", count: 2 }],
      servers: [server("s", 9)],
      calls: [{ agent: "secret", server: "s", calls: 9, errors: 0 }],
      hidden: new Set(["secret"]),
    }),
  );
  assert.deepEqual(
    graph.nodes.map((node) => node.name),
    ["main", "Sub", "s"],
  );
  assert.deepEqual(
    graph.edges.map((edge) => edge.kind),
    ["handoff"],
  );
});

test("an agent and a server with one key stay two nodes", () => {
  const graph = topologyModel(rows({ agents: [agent("x", 1)], servers: [server("x", 1)] }));
  assert.deepEqual(
    graph.nodes.map((node) => node.id),
    ["agent:x", "mcp:x"],
  );
});

test("the caps keep the busiest nodes and report the rest as counts", () => {
  const graph = topologyModel(
    rows({
      agents: Array.from({ length: MAX_MAP_AGENTS + 3 }, (_, i) => agent(`a${i}`, i)),
      servers: Array.from({ length: MAX_MAP_SERVERS + 2 }, (_, i) => server(`s${i}`, i)),
      calls: [{ agent: "a0", server: "s9", calls: 1, errors: 0 }],
    }),
  );
  assert.equal(graph.nodes.length, MAX_MAP_AGENTS + MAX_MAP_SERVERS);
  assert.equal(graph.nodes[0].key, `a${MAX_MAP_AGENTS + 2}`);
  assert.deepEqual(graph.omitted, {
    agents: 3,
    servers: 2,
    providers: 0,
    clients: 0,
    atLeast: false,
  });
  assert.deepEqual(graph.edges, [], "no edge to a node left out");
});

test("a read at its limit makes the rest a lower bound", () => {
  const agents = Array.from({ length: 200 }, (_, i) => agent(`a${i}`, i));
  assert.equal(topologyModel(rows({ agents })).omitted.atLeast, true);
});

test("the agents and the servers are read at once, and the calls of the servers with the overrides' merges", {
  timeout: 2_000,
}, async () => {
  const started: string[] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = async <T>(name: string, value: T): Promise<T> => {
    started.push(name);
    // The calls wait for the servers: the gate opens on the agents and the servers.
    if (started.length === 2) release();
    await gate;
    return value;
  };
  let merges: ReadonlyMap<string, string> | undefined;
  const deps = {
    agents: {
      listOverrides: async () => [],
      readActivity: () => read("agents", { agents: [agent("a", 3)], handoffs: [] }),
    } as unknown as AgentStore,
    db: { execute: async () => [] } as unknown as TopologyDeps["db"],
    mcp: {
      servers: () =>
        read("servers", {
          servers: [server("docs", 2)],
          environments: [],
        } as unknown as McpServerList),
      calls: (_projectId, _window, given) => {
        merges = given;
        return read("calls", [{ agent: "a", server: "docs", calls: 2, errors: 0 }]);
      },
    },
  } satisfies TopologyDeps;
  const window = { since: new Date(0), until: new Date(1) };
  const graph = await readTopology("project", window, deps);
  assert.deepEqual([...started].sort(), ["agents", "calls", "servers"]);
  assert.deepEqual(merges, new Map());
  assert.deepEqual(
    graph.edges.map(({ from, to }) => `${from}>${to}`),
    ["agent:a>mcp:docs"],
  );
});

test("a window without an MCP server reads no calls", async () => {
  const deps = {
    agents: {
      listOverrides: async () => [],
      readActivity: async () => ({ agents: [agent("a", 3)], handoffs: [] }),
    } as unknown as AgentStore,
    db: { execute: async () => [] } as unknown as TopologyDeps["db"],
    mcp: {
      servers: async () => ({ servers: [], environments: [] }) as unknown as McpServerList,
      calls: () => assert.fail("the calls are read only when the window has an MCP server"),
    },
    systems: async () => ({ providers: [], providerCalls: [], clients: [] }),
  } satisfies TopologyDeps;
  const graph = await readTopology("project", { since: new Date(0), until: new Date(1) }, deps);
  assert.deepEqual(
    graph.nodes.map((node) => node.id),
    ["agent:a"],
  );
});

import type { Topology, TopologyEdge, TopologyNode } from "../topology";
import { evalTone, HEALTH_LINES } from "../topology-view";
import type { WordWidths } from "./names";

/** Graphs for the tests of the isometric map, with invented names and figures. */

export function node(id: string, count: number, extra: Partial<TopologyNode> = {}): TopologyNode {
  const [kind = "agent", name = ""] = id.split(":");
  const { errorRate = 0, p95Ms = null, evals = null } = extra;
  return {
    id,
    kind: (id === "project" ? "project" : kind) as TopologyNode["kind"],
    key: name,
    name: name || "This project",
    count,
    errorRate,
    failing: false,
    unhealthy:
      errorRate >= HEALTH_LINES.errorRate.failing ||
      (p95Ms ?? 0) >= HEALTH_LINES.p95Ms.failing ||
      evalTone(evals) === "failing",
    repo: null,
    costUsd: null,
    p95Ms,
    evals,
    ...extra,
  };
}

export function edge(from: string, to: string, count: number): TopologyEdge {
  const kind = from.startsWith("client")
    ? "client"
    : to.startsWith("llm")
      ? "llm"
      : to.startsWith("mcp")
        ? "call"
        : "handoff";
  return { kind, from, to, count, errors: kind === "handoff" ? null : 0 };
}

export function graphOf(nodes: TopologyNode[], edges: TopologyEdge[] = []): Topology {
  return {
    nodes,
    edges,
    omitted: { agents: 0, servers: 0, providers: 0, clients: 0, atLeast: false },
  };
}

/** Word widths near those of the page, with no page to measure them. */
export function widthsOf(systems: readonly { id: string; name: string }[]) {
  return new Map(
    systems.map(({ id, name }): [string, WordWidths] => [
      id,
      { name: Math.min(180, name.length * 7.3), value: 64, facts: 150 },
    ]),
  );
}

/** Numbers from 0 to 1, always the same for one seed. */
export function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A graph up to the caps of the map: cycles and handoffs to itself, callers with no repository,
 * servers with one, and systems with no line.
 */
export function randomGraph(seed: number): Topology {
  const random = randomFrom(seed);
  const upTo = (most: number) => Math.floor(random() * (most + 1));
  const some = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  const repos = [null, "acme/app", "acme/shop", "acme/ops"].slice(0, 1 + upTo(3));
  const volume = () => Math.ceil(10 ** (random() * 4.5));
  const many = (kind: string, most: number, extra: () => Partial<TopologyNode> = () => ({})) =>
    Array.from({ length: upTo(most) }, (_, at) =>
      node(`${kind}:${"name_".repeat(1 + upTo(4))}${at}`, volume(), extra()),
    );
  const agents = many("agent", 24, () => ({
    repo: some(repos),
    errorRate: random() < 0.1 ? 0.2 : 0,
    kind: some(["agent", "agent", "workflow", "task"]),
  }));
  const servers = many("mcp", 12, () => ({ repo: random() < 0.3 ? some(repos) : null }));
  const providers = many("llm", 6);
  const clients = many("client", 10);
  const callers = random() < 0.4 ? [...agents, node("project", volume())] : agents;
  const edges = new Map<string, TopologyEdge>();
  const link = (from: readonly TopologyNode[], to: readonly TopologyNode[], count: number) => {
    if (from.length === 0 || to.length === 0) return;
    for (let i = 0; i < count; i += 1) {
      const one = edge(some(from).id, some(to).id, volume());
      edges.set(`${one.from}|${one.to}`, one);
    }
  };
  link(agents, agents, upTo(20));
  link(callers, servers, upTo(24));
  link(callers, providers, upTo(20));
  link(clients, servers, upTo(12));
  return graphOf([...callers, ...servers, ...providers, ...clients], [...edges.values()]);
}

export function shuffled(graph: Topology, seed: number): Topology {
  const random = randomFrom(seed);
  const mixed = <T>(items: readonly T[]) =>
    items
      .map((item) => ({ item, at: random() }))
      .sort((a, b) => a.at - b.at)
      .map(({ item }) => item);
  return { ...graph, nodes: mixed(graph.nodes), edges: mixed(graph.edges) };
}

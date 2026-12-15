import type { EvalCorrectness } from "./systems-facts";
import type { Topology, TopologyNodeKind } from "./topology";

/**
 * What the maps of the Overview compute from a graph, with no read: the flat map's part of it and
 * the health lines of the isometric map's cards. Pure, so that a client bundle (the console, an
 * MCP App view) can import it without the reads of `topology.ts`.
 */

/** The caps of the flat map (`flatTopology`), which has less room. */
export const MAX_TOPOLOGY_AGENTS = 12;
export const MAX_TOPOLOGY_SERVERS = 8;

/**
 * The graph the flat map draws: its agents (a workflow as an agent), MCP servers and the project,
 * with the handoffs and the MCP calls. The isometric map draws the whole graph.
 */
export function flatTopology(graph: Topology): Topology {
  const asFlat = graph.nodes
    .filter((node) => FLAT_KINDS.has(node.kind))
    .map((node) => (node.kind === "workflow" ? { ...node, kind: "agent" as const } : node));
  const agents = asFlat.filter((node) => node.kind === "agent");
  const servers = asFlat.filter((node) => node.kind === "mcp");
  const kept = new Set([
    ...agents.slice(0, MAX_TOPOLOGY_AGENTS).map((node) => node.id),
    ...servers.slice(0, MAX_TOPOLOGY_SERVERS).map((node) => node.id),
  ]);
  const nodes = asFlat.filter((node) => node.kind === "project" || kept.has(node.id));
  const drawn = new Set(nodes.map((node) => node.id));
  return {
    nodes,
    edges: graph.edges.filter(
      (edge) =>
        (edge.kind === "handoff" || edge.kind === "call") &&
        drawn.has(edge.from) &&
        drawn.has(edge.to),
    ),
    omitted: {
      ...graph.omitted,
      agents: graph.omitted.agents + Math.max(0, agents.length - MAX_TOPOLOGY_AGENTS),
      servers: graph.omitted.servers + Math.max(0, servers.length - MAX_TOPOLOGY_SERVERS),
    },
  };
}

const FLAT_KINDS: ReadonlySet<TopologyNodeKind> = new Set(["agent", "workflow", "mcp", "project"]);

/**
 * What a node shows as unhealthy: a share of failures, a p95 time or an eval correctness past
 * its red line (the card's chips use the same lines).
 */
export const HEALTH_LINES = {
  /** Failure share: watch from, failing from. */
  errorRate: { watch: 0.02, failing: 0.05 },
  /** p95 in ms: watch from, failing from. */
  p95Ms: { watch: 10_000, failing: 30_000 },
  /** Eval correctness: healthy from, watch from; failing below. */
  evals: { healthy: 0.9, watch: 0.75 },
} as const;

export type HealthTone = "ok" | "watch" | "failing" | "none";

export function errorTone(rate: number): HealthTone {
  if (rate >= HEALTH_LINES.errorRate.failing) return "failing";
  return rate >= HEALTH_LINES.errorRate.watch ? "watch" : "ok";
}

export function p95Tone(ms: number | null): HealthTone {
  if (ms === null) return "none";
  if (ms >= HEALTH_LINES.p95Ms.failing) return "failing";
  return ms >= HEALTH_LINES.p95Ms.watch ? "watch" : "ok";
}

export function evalTone(evals: EvalCorrectness | null): HealthTone {
  if (evals === null) return "none";
  if (evals.correct >= HEALTH_LINES.evals.healthy) return "ok";
  return evals.correct >= HEALTH_LINES.evals.watch ? "watch" : "failing";
}

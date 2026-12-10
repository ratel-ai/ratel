import { formatInteger, formatPercent } from "@/lib/synthesis/traces/v2/format";
import type { TopologyNode } from "@/lib/views/project-entities/topology";
import type { PlacedEdge } from "@/lib/views/project-entities/topology-layout";

/** The words of the topology map: its boxes, its edges and the list a screen reader gets. */

export function nodeText(node: TopologyNode): string {
  const kind = { agent: "Agent ", mcp: "MCP server ", project: "" }[node.kind];
  return `${kind}${node.name}: ${countText(node)}, ${errorText(node)}`;
}

/** An agent's rate is its runs with an error span (a failed tool call is enough), not its failed runs. */
export function errorText(node: TopologyNode): string {
  const rate = formatPercent(node.errorRate);
  return node.kind === "agent" ? `${rate} with an error` : `${rate} errors`;
}

export function edgeText(edge: PlacedEdge): string {
  if (edge.kind === "handoff")
    return `${edge.fromName} hands work to ${edge.toName}: ${plural(edge.count, "handoff")}`;
  return `${edge.fromName} calls ${edge.toName}: ${plural(edge.count, "call")}, ${plural(edge.errors ?? 0, "error")}`;
}

export function countText(node: TopologyNode): string {
  return plural(node.count, node.kind === "agent" ? "run" : "call");
}

export function plural(count: number, noun: string): string {
  return `${formatInteger(count)} ${noun}${count === 1 ? "" : "s"}`;
}

/** The text, cut with an ellipsis where it would run past the box; the title keeps it whole. */
export function cut(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

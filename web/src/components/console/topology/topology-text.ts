import { formatInteger, formatPercent } from "@/lib/synthesis/traces/v2/format";
import type { TopologyNode } from "@/lib/views/project-entities/topology";

/** The words of a system in the list that a screen reader gets, and of a count. */

export function nodeText(node: TopologyNode): string {
  const kind = {
    agent: "Agent ",
    workflow: "Workflow ",
    task: "Task ",
    mcp: "MCP server ",
    llm: "LLM provider ",
    client: "MCP client ",
    project: "",
  }[node.kind];
  return `${kind}${node.name}: ${countText(node)}, ${errorText(node)}`;
}

/** An agent's rate is its runs with an error span (a failed tool call is enough), not its failed runs. */
function errorText(node: TopologyNode): string {
  const rate = formatPercent(node.errorRate);
  return runs(node) ? `${rate} with an error` : `${rate} errors`;
}

function countText(node: TopologyNode): string {
  return plural(node.count, runs(node) ? "run" : "call");
}

/** Agents, workflows and tasks count runs; the other systems count calls. */
function runs(node: TopologyNode): boolean {
  return node.kind === "agent" || node.kind === "workflow" || node.kind === "task";
}

export function plural(count: number, noun: string): string {
  return `${formatInteger(count)} ${noun}${count === 1 ? "" : "s"}`;
}

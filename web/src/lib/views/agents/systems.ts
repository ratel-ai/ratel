import type { McpRole } from "@/lib/ingest/otlp/dimensions";
import { mcpServerHref } from "@/lib/views/mcp-servers/paths";
import { type AgentsQuery, agentHref } from "./paths";

/**
 * The Systems pages: All Systems merges agents, workflows and MCP servers; Agents and Workflows
 * each show their own systems. A workflow is a system whose runs start at an `invoke_workflow`
 * span (`AgentRow.workflow`).
 */

export type SystemList = "agents" | "workflows";

export interface SystemRow {
  name: string;
  kind: string;
  href: string;
  calls: number;
  errors: number;
}

type AgentLike = {
  key: string;
  displayName: string;
  calls: number;
  errors: number;
  hidden: boolean;
  workflow?: boolean;
};

type ServerLike = {
  key: string;
  displayName: string;
  role: McpRole;
  calls: number;
  errors: number;
};

/** All Systems: the agents and workflows first, then the MCP servers, each linked to its page. */
export function systemRows(
  projectId: string,
  agents: readonly AgentLike[],
  servers: readonly ServerLike[],
  query: AgentsQuery,
): SystemRow[] {
  return [
    ...agents.map((row) => ({
      name: row.displayName,
      kind: row.workflow ? "Workflow" : "Agent",
      calls: row.calls,
      errors: row.errors,
      href: agentHref(projectId, row.key, { ...query, workflow: row.workflow }),
    })),
    ...servers.map((row) => ({
      name: row.displayName,
      kind: `MCP server · ${row.role}`,
      calls: row.calls,
      errors: row.errors,
      href: mcpServerHref(projectId, row.key, { ...query, role: row.role }),
    })),
  ];
}

/** One list's rows: its own kind of system, the hidden ones only when asked for. */
export function listRows<Row extends AgentLike>(
  rows: readonly Row[],
  list: SystemList,
  showHidden: boolean,
): { shown: Row[]; hiddenCount: number } {
  const own = rows.filter((row) => Boolean(row.workflow) === (list === "workflows"));
  return {
    shown: showHidden ? own : own.filter((row) => !row.hidden),
    hiddenCount: own.filter((row) => row.hidden).length,
  };
}

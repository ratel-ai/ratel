/**
 * What an eval runs: an agent in a sandbox, or an MCP server that the code of a linked repository
 * provides (`code_mcp_servers`). Of a server, `mcp_task` gives a request to the reference agent,
 * and `mcp_call` calls one tool with fixed arguments. An eval keeps its kind: each kind reads its
 * rows in its own way.
 */

export const MCP_TARGET_KINDS = ["mcp_task", "mcp_call"] as const;
export type McpTargetKind = (typeof MCP_TARGET_KINDS)[number];
export type TargetKind = "sandbox" | McpTargetKind;

export type SandboxTarget = { kind: "sandbox" };
export type McpTarget = { kind: McpTargetKind; serverId: string };
export type EvalTarget = SandboxTarget | McpTarget;

export const SANDBOX_TARGET: SandboxTarget = { kind: "sandbox" };

export function isMcpTarget(target: EvalTarget): target is McpTarget {
  return target.kind !== "sandbox";
}

/** The two columns of a target, of an eval version and of a run. */
export type TargetColumns = { targetKind: TargetKind; mcpServerId: string | null };

export function targetColumns(target: EvalTarget): TargetColumns {
  return { targetKind: target.kind, mcpServerId: isMcpTarget(target) ? target.serverId : null };
}

export function targetOf({ targetKind, mcpServerId }: TargetColumns): EvalTarget {
  if (targetKind === "sandbox") return SANDBOX_TARGET;
  if (!mcpServerId) throw new Error(`a target of the kind ${targetKind} names no MCP server`);
  return { kind: targetKind, serverId: mcpServerId };
}

import type { UsageSubject } from "@/lib/contracts/usage-limits";
import type { WorkResult } from "../program";
import type { ServerTool, ToolAnswer } from "../server/client";

/**
 * The agent that does the tasks of an eval of an MCP server. There is one: a loop on a Claude Sonnet
 * model (`reference-agent.ts`). Another client of MCP servers gets an adapter of this port.
 *
 * The agent runs in the worker of Ratel, never in the VM of the server: the VM runs the code of a
 * customer, so no credential of a model goes there. The agent gets the tools as data and a function
 * that calls one.
 */
export type ReferenceAgent = {
  /** Why the agent cannot run now, before a container starts. Null: it can. */
  problem(subject: UsageSubject): Promise<string | null>;
  run(task: AgentTask): Promise<WorkResult>;
};

export type AgentTask = {
  subject: UsageSubject;
  /** The input of the row. */
  input: unknown;
  /** The date that the agent gets as today, `YYYY-MM-DD`. Null: the UTC date at the start of the run. */
  date: string | null;
  tools: readonly ServerTool[];
  /** Why Ratel does not run this tool, or null. */
  refusal(tool: ServerTool): string | null;
  call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolAnswer>;
  signal: AbortSignal;
};

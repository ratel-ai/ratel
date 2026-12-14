import { dispatchOperation } from "@/lib/mcp/dispatch";
import { assembleOperations } from "@/lib/mcp/operations";
import { evalsForCaller } from "@/lib/mcp/operations/evals";
import { sessionIssueToolsForCaller } from "@/lib/mcp/operations/session-issue-tools";
import {
  type AgentToolset,
  type AgentToolsetDeps,
  type AgentToolsetOptions,
  buildAgentToolsetWith,
} from "./toolset-builder";

/**
 * The tools of one agent run with the app's operations, flags and dispatch by default
 * (`toolset-builder.ts` builds them from the deps it is given, and imports none of the app).
 */

export {
  type AgentToolCall,
  type AgentToolset,
  type AgentToolsetDeps,
  type AgentToolsetOptions,
  type ConsentRefusal,
  consentRefusal,
} from "./toolset-builder";

export const defaultToolsetDeps: AgentToolsetDeps = {
  // The routine tools are the agent's too: it reads the routines and proposes new ones.
  operations: (options) => assembleOperations({ ...options, projectAgentToolset: true }),
  evalsEnabled: evalsForCaller,
  sessionIssueTools: sessionIssueToolsForCaller,
  dispatch: (operationId, args, { registry, auth }) =>
    dispatchOperation(operationId, args, { registry, auth }),
};

/** The toolset for an auth context: only the operations that the flags and the identity allow. */
export function buildAgentToolset(
  options: AgentToolsetOptions,
  deps: Partial<AgentToolsetDeps> = {},
): Promise<AgentToolset> {
  return buildAgentToolsetWith(options, { ...defaultToolsetDeps, ...deps });
}

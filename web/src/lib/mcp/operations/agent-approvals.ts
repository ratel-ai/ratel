import { z } from "zod";
import type { ApproverLookup } from "@/lib/agents/cards/wiring";
import type { AgentAccessDeps } from "@/lib/agents/threads/actions";
import {
  type ApprovalActionDeps,
  approveAgentAction,
  denyAgentAction,
} from "@/lib/agents/threads/approval-actions";
import { approvalActionDeps } from "@/lib/agents/threads/approval-wiring";
import { approvalDto } from "@/lib/agents/threads/dto";
import { mcpApprover } from "@/lib/mcp/operations/agent-cards";
import { projectScoped } from "@/lib/mcp/operations/params";
import {
  agentRefusal,
  defaultProjectAgentDeps,
  mcpAgentAccess,
} from "@/lib/mcp/operations/project-agent";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";

/**
 * The inline approvals of an interactive thread over MCP (plan decision interactive-acts-directly):
 * approve a call that the agent waits on (it runs as the Project Agent, with the caller as the
 * approver and the surface `interactive` in the audit), or deny it (nothing runs). Each calls the
 * same action as the console's small chat. Listed with the other agent operations.
 */

export interface AgentApprovalOperationDeps {
  enabled: AgentAccessDeps["enabled"];
  approvalDeps(access: AgentAccessDeps, approver: ApproverLookup): ApprovalActionDeps;
}

export const defaultAgentApprovalDeps: AgentApprovalOperationDeps = {
  enabled: defaultProjectAgentDeps.enabled,
  approvalDeps: approvalActionDeps,
};

const params = z.object({
  ...projectScoped,
  threadId: z.string().uuid().describe("The interactive thread, as get_agent_thread shows it."),
  approvalId: z
    .string()
    .uuid()
    .describe("The pending approval, from the approvals of get_agent_thread."),
});

export function agentApprovalOperations(
  deps: AgentApprovalOperationDeps = defaultAgentApprovalDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "approve_agent_action",
      domain: "writes",
      title: "Approve the agent's change",
      description:
        "Approve a change that the project agent waits on in an interactive thread. The stored call runs once as the project agent, with you as the approver; you need the right to make the same call yourself. The agent gets the result and goes on.",
      keywords: ["approve", "agent approval", "interactive", "inline approval"],
      scope: "project",
      mutates: true,
      params,
      async execute(ctx, input) {
        const approved = await approveAgentAction(
          { projectId: ctx.projectId, threadId: input.threadId, approvalId: input.approvalId },
          deps.approvalDeps(mcpAgentAccess(ctx, deps.enabled), mcpApprover(ctx)),
        );
        if (!approved.ok) throw agentRefusal(approved.error);
        return { data: { approval: approvalDto(approved.approval) } };
      },
    }),
    defineOperation({
      id: "deny_agent_action",
      domain: "writes",
      title: "Deny the agent's change",
      description:
        "Deny a change that the project agent waits on in an interactive thread. Nothing runs and no data changes; the agent goes on without it.",
      keywords: ["deny", "agent approval", "interactive", "inline approval"],
      scope: "project",
      mutates: true,
      params,
      async execute(ctx, input) {
        const denied = await denyAgentAction(
          { projectId: ctx.projectId, threadId: input.threadId, approvalId: input.approvalId },
          deps.approvalDeps(mcpAgentAccess(ctx, deps.enabled), mcpApprover(ctx)),
        );
        if (!denied.ok) throw agentRefusal(denied.error);
        return { data: { approval: approvalDto(denied.approval) } };
      },
    }),
  ];
}

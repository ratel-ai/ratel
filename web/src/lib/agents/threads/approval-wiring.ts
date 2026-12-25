import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { type ApproverLookup, applyAsProjectAgent, approverCheck } from "@/lib/agents/cards/wiring";
import { invalidateAgentViews } from "@/lib/agents/invalidate";
import { getDb } from "@/lib/platform/db/client";
import type { AgentAccessDeps } from "./actions";
import { APPROVE_REFUSAL_PREFIX, type ApprovalActionDeps } from "./approval-actions";
import { createDrizzleApprovalStore } from "./approvals";
import { createDrizzleThreadStore } from "./store";

/**
 * The approve and deny actions wired to the database and the Project Agent: the console's server
 * actions and the MCP operations pass their own access check and the approver's rights, as for a
 * card's accept (`cards/wiring.ts`). Both invalidate the agent's pages after a decision.
 */
export function approvalActionDeps(
  access: AgentAccessDeps,
  approver: ApproverLookup,
): ApprovalActionDeps {
  const db = getDb();
  return {
    ...access,
    threads: createDrizzleThreadStore(db),
    approvals: createDrizzleApprovalStore(db),
    audit: createDrizzleAuditStore(db),
    checkApprover: approverCheck(approver, APPROVE_REFUSAL_PREFIX),
    applyOperation: applyAsProjectAgent,
    invalidate: (projectId) => invalidateAgentViews(projectId),
    now: () => new Date(),
  };
}

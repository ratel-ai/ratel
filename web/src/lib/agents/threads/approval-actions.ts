import type { AuditStore } from "@/lib/agents/audit/store";
import type { ApplyResult } from "@/lib/agents/cards/actions";
import type { ApprovedCall } from "@/lib/agents/cards/rights";
import { parseProjectUuid } from "@/lib/console/scope/cookie";
import { type AgentAccessDeps, type AgentSubject, authorizeAgent, visibleThread } from "./actions";
import { type AgentApproval, type ApprovalStore, approvalLapsed } from "./approvals";
import type { ThreadStore } from "./store";

/**
 * A member approves or denies an inline approval of an interactive thread (`approvals.ts`), on
 * the console and on MCP. Approve does what accepting a card does (`cards/actions.ts`): it checks
 * that the approver could make the call directly, moves the approval out of `pending` (the first
 * decision wins), runs exactly the stored call as the Project Agent, and writes an audit entry
 * with the approver and the surface `interactive`. Deny runs nothing. Each decision is a line in
 * the thread; the waiting run reads the outcome and goes on.
 *
 * An approval is valid only while its run waits for it. When that run ended or died, when a later
 * run works on the thread, or when the approval is older than the run's wait, a decision expires
 * it and runs nothing.
 */

export interface ApprovalActionDeps extends AgentAccessDeps {
  threads: Pick<ThreadStore, "getThread" | "appendMessage">;
  approvals: Pick<ApprovalStore, "get" | "claim" | "finish">;
  audit: Pick<AuditStore, "record">;
  /** Why this approver may not let the Project Agent make the call, or null (`cards/rights.ts`). */
  checkApprover(call: ApprovedCall, subject: AgentSubject): Promise<string | null>;
  /** Run the call as the Project Agent. */
  applyOperation(call: Pick<ApprovedCall, "projectId" | "action">): Promise<ApplyResult>;
  /** Invalidates the pages that show the thread and what the call changed, after a decision. */
  invalidate(projectId: string): void;
  now(): Date;
}

export type ApprovalResult = { ok: true; approval: AgentApproval } | { ok: false; error: string };

const INVALID = { ok: false, error: "The approval request is invalid." } as const;
const MISSING = { ok: false, error: "This approval does not exist." } as const;
const EXPIRED = {
  ok: false,
  error: "This approval expired: the run that asked for it is over. Nothing ran.",
} as const;
export const APPROVE_REFUSAL_PREFIX = "You cannot approve this:";

/** Approve a pending call: it runs as the Project Agent, with the member as the approver. */
export async function approveAgentAction(
  raw: unknown,
  deps: ApprovalActionDeps,
): Promise<ApprovalResult> {
  const found = await pendingApproval(raw, deps);
  if (!found.ok) return found;
  const { subject, approval } = found;
  const call = {
    projectId: approval.projectId,
    organizationId: approval.organizationId,
    action: { operationId: approval.operationId, params: approval.params },
  };
  const refused = await deps.checkApprover(call, subject);
  if (refused) return { ok: false, error: refused };
  const claimed = await deps.approvals.claim(approval.id, "applying", decider(subject, deps));
  if (!claimed) return decided(await deps.approvals.get(approval.id));

  let applied: ApplyResult;
  try {
    applied = await deps.applyOperation(call);
  } catch (error) {
    applied = {
      ok: false,
      message: error instanceof Error ? error.message : "The operation failed.",
    };
  }
  const finished = await finishOrRead(deps, approval.id, applied);
  if (!finished) return MISSING;
  await deps.audit.record({
    projectId: approval.projectId,
    organizationId: approval.organizationId,
    agent: "project",
    approverId: subject.actor,
    approverName: subject.name,
    surface: "interactive",
    consent: "approval",
    threadId: approval.threadId,
    operationId: approval.operationId,
    params: approval.params,
    before: { status: "pending" },
    after: { status: finished.status, ...(applied.ok ? { result: applied.data } : {}) },
    outcome: applied.ok ? "ok" : "failed",
    ...(applied.ok ? {} : { error: applied.message }),
  });
  await say(
    deps,
    approval,
    applied.ok
      ? `${subject.name} approved ${approval.operationId}. It ran as the Project Agent.`
      : `${subject.name} approved ${approval.operationId}, but it failed: ${applied.message}`,
  );
  deps.invalidate(approval.projectId);
  return { ok: true, approval: finished };
}

/**
 * Write the operation's outcome on the approval. When the waiting run stopped waiting for it in
 * the meantime (it failed the approval with an unknown result), the approval stays as the run left
 * it; the audit entry still says what ran.
 */
async function finishOrRead(
  deps: ApprovalActionDeps,
  id: string,
  applied: ApplyResult,
): Promise<AgentApproval | null> {
  try {
    return await deps.approvals.finish(
      id,
      applied.ok ? { ok: true, result: applied.data } : { ok: false, error: applied.message },
    );
  } catch {
    return deps.approvals.get(id);
  }
}

/** Deny a pending call: nothing runs, and the agent goes on without it. */
export async function denyAgentAction(
  raw: unknown,
  deps: ApprovalActionDeps,
): Promise<ApprovalResult> {
  const found = await pendingApproval(raw, deps);
  if (!found.ok) return found;
  const { subject, approval } = found;
  const denied = await deps.approvals.claim(approval.id, "denied", decider(subject, deps));
  if (!denied) return decided(await deps.approvals.get(approval.id));
  await say(deps, approval, `${subject.name} denied ${approval.operationId}. It did not run.`);
  deps.invalidate(approval.projectId);
  return { ok: true, approval: denied };
}

/** The approval, when it is pending in a thread that the member sees and its run still waits. */
async function pendingApproval(
  raw: unknown,
  deps: ApprovalActionDeps,
): Promise<
  { ok: true; subject: AgentSubject; approval: AgentApproval } | { ok: false; error: string }
> {
  const input = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const threadId = uuidOf(input.threadId);
  const approvalId = uuidOf(input.approvalId);
  if (!threadId || !approvalId) return INVALID;
  const thread = await visibleThread({ store: deps.threads }, threadId, access.subject);
  if (!thread) return MISSING;
  const approval = await deps.approvals.get(approvalId);
  if (!approval || approval.threadId !== thread.id) return MISSING;
  if (approval.status !== "pending") return decided(approval);
  if (approvalLapsed(approval, thread, deps.now())) {
    const expired = await deps.approvals.claim(approval.id, "expired");
    return expired ? EXPIRED : decided(await deps.approvals.get(approval.id));
  }
  return { ok: true, subject: access.subject, approval };
}

function decided(approval: AgentApproval | null): { ok: false; error: string } {
  if (!approval) return MISSING;
  const who = approval.decidedName ? ` by ${approval.decidedName}` : "";
  return { ok: false, error: `This approval was already ${approval.status}${who}.` };
}

function decider(subject: AgentSubject, deps: Pick<ApprovalActionDeps, "now">) {
  return { id: subject.actor, name: subject.name, at: deps.now() };
}

async function say(deps: ApprovalActionDeps, approval: AgentApproval, text: string) {
  await deps.threads.appendMessage({
    threadId: approval.threadId,
    projectId: approval.projectId,
    author: "system",
    parts: [{ type: "text", text }],
    runJobId: null,
  });
}

function uuidOf(raw: unknown): string | null {
  return typeof raw === "string" ? parseProjectUuid(raw) : null;
}

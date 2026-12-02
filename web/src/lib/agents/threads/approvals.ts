import { and, asc, eq } from "drizzle-orm";
import { agentApprovals } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import type { ThreadStore } from "./store";
import type { AgentThread } from "./types";

/**
 * The inline approvals of interactive mode (plan decision interactive-acts-directly). An `act`
 * call of an interactive run does not run and does not become a proposal card: it becomes a
 * pending approval in its thread, and the run waits for the member. The member approves (the call
 * runs as the Project Agent, `approval-actions.ts`) or denies (nothing runs); the run reads the
 * outcome and goes on with it. An approval nobody decided expires when the run stops waiting or
 * ends, so a late approval never runs a call that the run gave up on.
 */

export type ApprovalStatus = "pending" | "applying" | "approved" | "failed" | "denied" | "expired";

export type AgentApproval = {
  id: string;
  threadId: string;
  projectId: string;
  organizationId: string;
  runJobId: string | null;
  operationId: string;
  /** The call's params as it runs; secret params are never in it. */
  params: Record<string, unknown>;
  status: ApprovalStatus;
  decidedBy: string | null;
  decidedName: string | null;
  decidedAt: Date | null;
  result: unknown;
  error: string | null;
  createdAt: Date;
};

export type NewApproval = Pick<
  AgentApproval,
  "threadId" | "projectId" | "organizationId" | "runJobId" | "operationId" | "params"
>;

export type Decider = { id: string; name: string; at: Date };

export interface ApprovalStore {
  create(input: NewApproval): Promise<AgentApproval>;
  get(id: string): Promise<AgentApproval | null>;
  listForThread(threadId: string): Promise<AgentApproval[]>;
  /**
   * Move a pending approval to `to`; the first change wins. Null when it is no longer pending.
   * `by` names the member who decided (absent for an expiry).
   */
  claim(
    id: string,
    to: "applying" | "denied" | "expired",
    by?: Decider,
  ): Promise<AgentApproval | null>;
  /** End an `applying` approval with the operation's outcome. */
  finish(
    id: string,
    outcome: { ok: true; result: unknown } | { ok: false; error: string },
  ): Promise<AgentApproval>;
  /**
   * Move an `applying` approval whose approve request never wrote a result to `failed`. Null when
   * it is no longer `applying` (the request finished after all).
   */
  failStale(id: string, error: string): Promise<AgentApproval | null>;
  /** Expire the run's approvals that are still pending; returns how many. */
  expireRun(threadId: string, runJobId: string): Promise<number>;
}

/** What the waiting tool call answers the model. */
export type ApprovalOutcome =
  | { ok: true; approved: true; data: unknown }
  | {
      isError: true;
      error: "denied" | "expired" | "failed" | "unknown";
      operationId: string;
      message: string;
    };

export type ApprovalWaitDeps = {
  thread: AgentThread;
  runJobId: string;
  approvals: ApprovalStore;
  threads: Pick<ThreadStore, "appendMessage" | "heartbeat">;
  /** A call's args as they may be stored (secrets redacted). */
  redact(operationId: string, args: Record<string, unknown>): Record<string, unknown>;
  /** How long the run waits for the member before the approval expires. */
  timeoutMs: number;
  /** How long an approved call may stay `applying` before the run stops waiting for its result. */
  applyingTimeoutMs?: number;
  pollMs: number;
  sleep(ms: number): Promise<void>;
  now(): number;
};

/**
 * The waits end inside the budget of the run's job (`agent_run`, 5 minutes), so a run that waits
 * for a member does not hold the job runner past it: 3 minutes for the decision, then at most 1
 * minute for an approved call to write its result.
 */
export const APPROVAL_TIMEOUT_MS = 3 * 60_000;
export const APPROVAL_APPLYING_TIMEOUT_MS = 60_000;
export const APPROVAL_POLL_MS = 1_500;
/**
 * A waiting run writes its heartbeat this often, not at each poll: the reaper spares a run with a
 * heartbeat in the last 3 minutes.
 */
export const WAIT_HEARTBEAT_MS = 30_000;
const UNKNOWN_RESULT =
  "The member approved it and it started, but its result is unknown. It may have run: read the data before you try again.";

/**
 * Hold an `act` call for the member's approval: write the pending approval and its line in the
 * thread, then wait for the decision (with a heartbeat, so the run counts as alive). Returns the
 * operation's result after an approval, or why it did not run. The wait always ends: a pending
 * approval expires at the timeout, and an approved call that writes no result within
 * `applyingTimeoutMs` (its approve request died) is failed with an unknown result.
 */
export async function waitForApproval(
  call: { operationId: string; args: Record<string, unknown> },
  deps: ApprovalWaitDeps,
): Promise<ApprovalOutcome> {
  const { thread } = deps;
  const approval = await deps.approvals.create({
    threadId: thread.id,
    projectId: thread.projectId,
    organizationId: thread.organizationId,
    runJobId: deps.runJobId,
    operationId: call.operationId,
    params: call.args,
  });
  await deps.threads.appendMessage({
    threadId: thread.id,
    projectId: thread.projectId,
    author: "agent",
    parts: [
      {
        type: "approval",
        approvalId: approval.id,
        operationId: call.operationId,
        args: deps.redact(call.operationId, call.args),
      },
      { type: "text", text: `${call.operationId} changes data. Approve it to run it, or deny it.` },
    ],
    runJobId: deps.runJobId,
  });

  const deadline = deps.now() + deps.timeoutMs;
  const applyingTimeoutMs = deps.applyingTimeoutMs ?? APPROVAL_APPLYING_TIMEOUT_MS;
  let applyingSince: number | null = null;
  let lastBeat: number | null = null;
  while (true) {
    const current = await deps.approvals.get(approval.id);
    const outcome = current ? approvalOutcome(current) : null;
    if (outcome) return outcome;
    if (current?.status === "applying") {
      applyingSince ??= deps.now();
      if (deps.now() - applyingSince >= applyingTimeoutMs) {
        const failed = await deps.approvals.failStale(approval.id, UNKNOWN_RESULT);
        // Null: the approve request wrote its result at the last moment. Read it on the next turn.
        if (failed) {
          return {
            isError: true,
            error: "unknown",
            operationId: call.operationId,
            message: UNKNOWN_RESULT,
          };
        }
      }
    } else if (deps.now() >= deadline) {
      const expired = await deps.approvals.claim(approval.id, "expired");
      // A member decided at the last moment: read their decision on the next turn.
      if (expired) return approvalOutcome(expired) as ApprovalOutcome;
    }
    if (lastBeat === null || deps.now() - lastBeat >= WAIT_HEARTBEAT_MS) {
      await deps.threads.heartbeat(thread.id);
      lastBeat = deps.now();
    }
    await deps.sleep(deps.pollMs);
  }
}

/**
 * True when a pending approval is no longer the one its run waits for: the thread's run is over or
 * died, a later run works on the thread, or the approval is older than the wait. Such an approval
 * must not run its call.
 */
export function approvalLapsed(
  approval: Pick<AgentApproval, "runJobId" | "createdAt">,
  thread: Pick<AgentThread, "status" | "runJobId">,
  now: Date,
  timeoutMs: number = APPROVAL_TIMEOUT_MS,
): boolean {
  if (thread.status !== "running" || thread.runJobId !== approval.runJobId) return true;
  return now.getTime() - approval.createdAt.getTime() > timeoutMs;
}

/** What the run does with an approval's state; null while it is pending or applying. */
export function approvalOutcome(approval: AgentApproval): ApprovalOutcome | null {
  const { operationId } = approval;
  switch (approval.status) {
    case "pending":
    case "applying":
      return null;
    case "approved":
      return { ok: true, approved: true, data: approval.result };
    case "failed":
      return {
        isError: true,
        error: "failed",
        operationId,
        message: `The member approved it, but it failed: ${approval.error ?? "error"}.`,
      };
    case "denied":
      return {
        isError: true,
        error: "denied",
        operationId,
        message: `${approval.decidedName ?? "The member"} denied it. It did not run and nothing changed. Go on without it.`,
      };
    case "expired":
      return {
        isError: true,
        error: "expired",
        operationId,
        message: "Nobody approved it in time. It did not run and nothing changed.",
      };
  }
}

type Db = ReturnType<typeof getDb>;
type Row = typeof agentApprovals.$inferSelect;

export function createDrizzleApprovalStore(db: Db): ApprovalStore {
  return {
    async create(input) {
      const [row] = await db.insert(agentApprovals).values(input).returning();
      return toApproval(row as Row);
    },

    async get(id) {
      const [row] = await db.select().from(agentApprovals).where(eq(agentApprovals.id, id));
      return row ? toApproval(row) : null;
    },

    async listForThread(threadId) {
      const rows = await db
        .select()
        .from(agentApprovals)
        .where(eq(agentApprovals.threadId, threadId))
        .orderBy(asc(agentApprovals.createdAt), asc(agentApprovals.id));
      return rows.map(toApproval);
    },

    async claim(id, to, by) {
      const [row] = await db
        .update(agentApprovals)
        .set({
          status: to,
          ...(by ? { decidedBy: by.id, decidedName: by.name, decidedAt: by.at } : {}),
        })
        .where(and(eq(agentApprovals.id, id), eq(agentApprovals.status, "pending")))
        .returning();
      return row ? toApproval(row) : null;
    },

    async finish(id, outcome) {
      const [row] = await db
        .update(agentApprovals)
        .set(
          outcome.ok
            ? { status: "approved", result: outcome.result ?? null }
            : { status: "failed", error: outcome.error },
        )
        .where(and(eq(agentApprovals.id, id), eq(agentApprovals.status, "applying")))
        .returning();
      if (!row) throw new Error("The approval is not being applied.");
      return toApproval(row);
    },

    async failStale(id, error) {
      const [row] = await db
        .update(agentApprovals)
        .set({ status: "failed", error })
        .where(and(eq(agentApprovals.id, id), eq(agentApprovals.status, "applying")))
        .returning();
      return row ? toApproval(row) : null;
    },

    async expireRun(threadId, runJobId) {
      const rows = await db
        .update(agentApprovals)
        .set({ status: "expired" })
        .where(
          and(
            eq(agentApprovals.threadId, threadId),
            eq(agentApprovals.runJobId, runJobId),
            eq(agentApprovals.status, "pending"),
          ),
        )
        .returning({ id: agentApprovals.id });
      return rows.length;
    },
  };
}

function toApproval(row: Row): AgentApproval {
  return {
    id: row.id,
    threadId: row.threadId,
    projectId: row.projectId,
    organizationId: row.organizationId,
    runJobId: row.runJobId,
    operationId: row.operationId,
    params: row.params as Record<string, unknown>,
    status: row.status as ApprovalStatus,
    decidedBy: row.decidedBy,
    decidedName: row.decidedName,
    decidedAt: row.decidedAt,
    result: row.result,
    error: row.error,
    createdAt: row.createdAt,
  };
}

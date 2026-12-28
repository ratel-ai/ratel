import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuditEntryInput } from "@/lib/agents/audit/store";
import {
  APPROVE_REFUSAL_PREFIX,
  type ApprovalActionDeps,
  approveAgentAction,
  denyAgentAction,
} from "./approval-actions";
import { createMemoryApprovalStore, createMemoryThreadStore } from "./test-support";

/**
 * Approve and deny of an inline approval: approve runs
 * exactly the stored call as the Project Agent with the member as approver and the surface
 * `interactive` in the audit; deny and a refused approver run nothing.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";

async function setup(options: { actor?: string; refuse?: string } = {}) {
  const threads = createMemoryThreadStore();
  const approvals = createMemoryApprovalStore(() => new Date("2026-12-01T09:59:00Z"));
  const audit: AuditEntryInput[] = [];
  const applied: unknown[] = [];
  const invalidated: string[] = [];
  const posted = await threads.store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "user_ana",
    text: "Delete the noisy alert.",
    privateTo: "user_ana",
    mode: "interactive",
  });
  const approval = await approvals.create({
    threadId: posted.threadId,
    projectId: PROJECT,
    organizationId: ORG,
    runJobId: posted.runJobId,
    operationId: "delete_alert",
    params: { alertId: "a1" },
  });
  const actor = options.actor ?? "user_ana";
  const deps: ApprovalActionDeps = {
    getSession: async () => ({ user: { id: actor, externalId: actor, name: "Ana" } }),
    findProjectScope: async () => ({ project: { id: PROJECT }, organization: { id: ORG } }),
    isRestricted: async () => false,
    threads: threads.store,
    approvals,
    audit: {
      async record(entry) {
        audit.push(entry);
        return { ...entry, id: "a", createdAt: new Date() };
      },
    },
    checkApprover: async () =>
      options.refuse ? `${APPROVE_REFUSAL_PREFIX} ${options.refuse}` : null,
    applyOperation: async (call) => {
      applied.push(call);
      return { ok: true, data: { deleted: true } };
    },
    invalidate: (projectId) => invalidated.push(projectId),
    now: () => new Date("2026-12-01T10:00:00Z"),
  };
  const input = { projectId: PROJECT, threadId: posted.threadId, approvalId: approval.id };
  return {
    deps,
    input,
    approvals,
    audit,
    applied,
    threads,
    threadId: posted.threadId,
    invalidated,
  };
}

test("approve runs exactly the stored call as the Project Agent and audits it as interactive", async () => {
  const { deps, input, audit, applied, approvals } = await setup();
  const approved = await approveAgentAction(input, deps);
  assert.ok(approved.ok);
  assert.equal(approved.approval.status, "approved");
  assert.deepEqual(applied, [
    {
      projectId: PROJECT,
      organizationId: ORG,
      action: { operationId: "delete_alert", params: { alertId: "a1" } },
    },
  ]);
  assert.equal(audit.length, 1);
  assert.equal(audit[0]?.surface, "interactive");
  assert.equal(audit[0]?.consent, "approval");
  assert.equal(audit[0]?.agent, "project");
  assert.equal(audit[0]?.approverId, "user_ana");
  assert.equal(audit[0]?.operationId, "delete_alert");
  assert.deepEqual(audit[0]?.params, { alertId: "a1" });
  assert.equal(audit[0]?.outcome, "ok");
  assert.equal(approvals.rows[0]?.decidedBy, "user_ana");
});

test("a member without the right is refused: nothing runs and the approval stays pending", async () => {
  const { deps, input, applied, audit, approvals } = await setup({
    refuse: "your role cannot delete alerts.",
  });
  const approved = await approveAgentAction(input, deps);
  assert.equal(approved.ok, false);
  assert.match(approved.ok ? "" : approved.error, /^You cannot approve this: your role/);
  assert.equal(applied.length, 0);
  assert.equal(audit.length, 0);
  assert.equal(approvals.rows[0]?.status, "pending");
});

test("deny runs nothing, leaves the data unchanged and says so in the thread", async () => {
  const { deps, input, applied, audit, threads, threadId } = await setup();
  const denied = await denyAgentAction(input, deps);
  assert.ok(denied.ok);
  assert.equal(denied.approval.status, "denied");
  assert.equal(applied.length, 0);
  assert.equal(audit.length, 0);
  const last = (await threads.store.listMessages(threadId)).at(-1);
  assert.match(JSON.stringify(last?.parts), /Ana denied delete_alert\. It did not run\./);
});

test("the first decision wins: a second one is refused and runs nothing", async () => {
  const { deps, input, applied } = await setup();
  assert.ok((await denyAgentAction(input, deps)).ok);
  const approved = await approveAgentAction(input, deps);
  assert.equal(approved.ok, false);
  assert.match(approved.ok ? "" : approved.error, /already denied by Ana/);
  assert.equal(applied.length, 0);
});

test("another member cannot see or decide the approval of a member's interactive thread", async () => {
  const { deps, input, applied } = await setup({ actor: "user_ben" });
  const approved = await approveAgentAction(input, deps);
  assert.deepEqual(approved, { ok: false, error: "This approval does not exist." });
  const denied = await denyAgentAction(input, deps);
  assert.deepEqual(denied, { ok: false, error: "This approval does not exist." });
  assert.equal(applied.length, 0);
});

test("a failed operation is audited as failed and the approval ends failed", async () => {
  const { deps, input, audit } = await setup();
  const approved = await approveAgentAction(input, {
    ...deps,
    applyOperation: async () => ({ ok: false, message: "alert not found" }),
  });
  assert.ok(approved.ok);
  assert.equal(approved.approval.status, "failed");
  assert.equal(audit[0]?.outcome, "failed");
  assert.equal(audit[0]?.error, "alert not found");
});

test("approve of an approval whose run died runs nothing and expires it", async () => {
  const { deps, input, applied, audit, approvals, threads, threadId } = await setup();
  const first = approvals.rows[0]?.runJobId ?? "";
  threads.endJob(first, "error");
  // A follow-up starts a second run of the same thread.
  const next = await threads.store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    threadId,
    authorId: "user_ana",
    text: "Are you there?",
  });
  assert.ok(next.runJobId && next.runJobId !== first);
  const approved = await approveAgentAction(input, deps);
  assert.equal(approved.ok, false);
  assert.match(approved.ok ? "" : approved.error, /expired/);
  assert.equal(applied.length, 0);
  assert.equal(audit.length, 0);
  assert.equal(approvals.rows[0]?.status, "expired");
});

test("approve of an approval whose run ended runs nothing, also with no later run", async () => {
  const { deps, input, applied, approvals, threads } = await setup();
  threads.endJob(approvals.rows[0]?.runJobId ?? "", "error");
  const approved = await approveAgentAction(input, deps);
  assert.equal(approved.ok, false);
  assert.match(approved.ok ? "" : approved.error, /expired/);
  assert.equal(applied.length, 0);
  assert.equal(approvals.rows[0]?.status, "expired");
});

test("approve of an approval older than the wait of its run runs nothing", async () => {
  const { deps, input, applied, approvals } = await setup();
  const late = new Date((approvals.rows[0]?.createdAt.getTime() ?? 0) + 11 * 60_000);
  const approved = await approveAgentAction(input, { ...deps, now: () => late });
  assert.equal(approved.ok, false);
  assert.match(approved.ok ? "" : approved.error, /expired/);
  assert.equal(applied.length, 0);
  assert.equal(approvals.rows[0]?.status, "expired");
});

test("deny of an approval whose run ended answers that it expired", async () => {
  const { deps, input, approvals, threads } = await setup();
  threads.endJob(approvals.rows[0]?.runJobId ?? "", "error");
  const denied = await denyAgentAction(input, deps);
  assert.equal(denied.ok, false);
  assert.match(denied.ok ? "" : denied.error, /expired/);
  assert.equal(approvals.rows[0]?.status, "expired");
});

test("an approve whose run gave up on it while it applied still audits what ran", async () => {
  const { deps, input, audit, approvals } = await setup();
  const approved = await approveAgentAction(input, {
    ...deps,
    applyOperation: async () => {
      await approvals.failStale(approvals.rows[0]?.id ?? "", "Its result is unknown.");
      return { ok: true, data: { deleted: true } };
    },
  });
  assert.ok(approved.ok);
  assert.equal(approved.approval.status, "failed");
  assert.equal(audit.length, 1);
  assert.equal(audit[0]?.outcome, "ok");
});

test("a decision invalidates the agent's pages; a refused one does not", async () => {
  const refused = await setup({ refuse: "your role cannot delete alerts." });
  assert.equal((await approveAgentAction(refused.input, refused.deps)).ok, false);
  assert.deepEqual(refused.invalidated, []);

  const approving = await setup();
  assert.ok((await approveAgentAction(approving.input, approving.deps)).ok);
  assert.deepEqual(approving.invalidated, [PROJECT]);
  assert.equal((await denyAgentAction(approving.input, approving.deps)).ok, false);
  assert.deepEqual(approving.invalidated, [PROJECT]);

  const denying = await setup();
  assert.ok((await denyAgentAction(denying.input, denying.deps)).ok);
  assert.deepEqual(denying.invalidated, [PROJECT]);
});

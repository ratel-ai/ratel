import assert from "node:assert/strict";
import { test } from "node:test";
import { jobBudgetMs } from "@/lib/jobs/policy";
import {
  APPROVAL_APPLYING_TIMEOUT_MS,
  APPROVAL_TIMEOUT_MS,
  type ApprovalWaitDeps,
  WAIT_HEARTBEAT_MS,
  waitForApproval,
} from "./approvals";
import { createMemoryApprovalStore, createMemoryThreadStore } from "./test-support";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const CALL = { operationId: "delete_alert", args: { alertId: "a1" } };

/** An interactive thread with a run, and the wait's deps on a fake clock. */
async function setup(onPoll: (poll: number, approvalId: string) => Promise<void> = async () => {}) {
  const threads = createMemoryThreadStore();
  const approvals = createMemoryApprovalStore();
  const posted = await threads.store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "user_ana",
    text: "Delete the noisy alert.",
    privateTo: "user_ana",
    mode: "interactive",
  });
  const thread = await threads.store.getThread(posted.threadId);
  assert.ok(thread && posted.runJobId);
  let clock = 0;
  let polls = 0;
  const deps: ApprovalWaitDeps = {
    thread,
    runJobId: posted.runJobId,
    approvals,
    threads: threads.store,
    redact: (_id, args) => args,
    timeoutMs: 10_000,
    pollMs: 1_000,
    sleep: async (ms) => {
      clock += ms;
      polls += 1;
      await onPoll(polls, approvals.rows[0]?.id ?? "");
    },
    now: () => clock,
  };
  return { threads, approvals, deps, thread };
}

test("an act call becomes one pending approval with its call fixed, shown in the thread", async () => {
  const { threads, approvals, deps, thread } = await setup(async (poll, id) => {
    if (poll === 1) {
      assert.equal(approvals.rows[0]?.status, "pending");
      await approvals.claim(id, "denied", { id: "user_ana", name: "Ana", at: new Date() });
    }
  });
  await waitForApproval(CALL, deps);
  assert.equal(approvals.rows.length, 1);
  assert.deepEqual(
    { operationId: approvals.rows[0]?.operationId, params: approvals.rows[0]?.params },
    { operationId: "delete_alert", params: { alertId: "a1" } },
  );
  const parts = (await threads.store.listMessages(thread.id)).flatMap((m) => m.parts);
  const part = parts.find((p) => p.type === "approval");
  assert.ok(part && part.type === "approval");
  assert.equal(part.approvalId, approvals.rows[0]?.id);
});

test("the wait answers the operation's result once the member approved and it ran", async () => {
  const { approvals, deps } = await setup(async (poll, id) => {
    if (poll === 2) {
      await approvals.claim(id, "applying", { id: "user_ana", name: "Ana", at: new Date() });
      await approvals.finish(id, { ok: true, result: { deleted: true } });
    }
  });
  const outcome = await waitForApproval(CALL, deps);
  assert.deepEqual(outcome, { ok: true, approved: true, data: { deleted: true } });
});

test("a denial tells the agent that nothing ran, so it goes on without it", async () => {
  const { approvals, deps } = await setup(async (_poll, id) => {
    await approvals.claim(id, "denied", { id: "user_ana", name: "Ana", at: new Date() });
  });
  const outcome = await waitForApproval(CALL, deps);
  assert.ok("isError" in outcome);
  assert.equal(outcome.error, "denied");
  assert.match(outcome.message, /Ana denied it\. It did not run and nothing changed/);
});

test("no decision before the timeout expires the approval; a late approval is refused", async () => {
  const { approvals, deps } = await setup();
  const outcome = await waitForApproval(CALL, deps);
  assert.ok("isError" in outcome);
  assert.equal(outcome.error, "expired");
  const id = approvals.rows[0]?.id ?? "";
  assert.equal(approvals.rows[0]?.status, "expired");
  assert.equal(await approvals.claim(id, "applying"), null);
});

test("the run's end expires its approvals that are still pending", async () => {
  const { approvals, thread, deps } = await setup();
  await approvals.create({
    threadId: thread.id,
    projectId: PROJECT,
    organizationId: ORG,
    runJobId: deps.runJobId,
    operationId: "delete_alert",
    params: {},
  });
  assert.equal(await approvals.expireRun(thread.id, deps.runJobId), 1);
  assert.equal(approvals.rows[0]?.status, "expired");
});

test("an approval stuck in applying ends the wait with an unknown result", async () => {
  const { approvals, deps } = await setup(async (poll, id) => {
    if (poll === 1) {
      await approvals.claim(id, "applying", { id: "user_ana", name: "Ana", at: new Date() });
    }
    assert.ok(poll < 200, "the wait must end");
  });
  const outcome = await waitForApproval(CALL, { ...deps, applyingTimeoutMs: 5_000 });
  assert.ok("isError" in outcome);
  assert.equal(outcome.error, "unknown");
  assert.match(outcome.message, /result is unknown/);
  assert.equal(approvals.rows[0]?.status, "failed");
  assert.match(approvals.rows[0]?.error ?? "", /unknown/);
});

test("an approval that finishes while it applies is read, not failed", async () => {
  const { approvals, deps } = await setup(async (poll, id) => {
    if (poll === 1) {
      await approvals.claim(id, "applying", { id: "user_ana", name: "Ana", at: new Date() });
    }
    if (poll === 4) await approvals.finish(id, { ok: true, result: { deleted: true } });
  });
  const outcome = await waitForApproval(CALL, { ...deps, applyingTimeoutMs: 5_000 });
  assert.deepEqual(outcome, { ok: true, approved: true, data: { deleted: true } });
});

test("the wait writes at most one heartbeat per 30 s", async () => {
  const { threads, deps } = await setup();
  let beats = 0;
  await waitForApproval(CALL, {
    ...deps,
    timeoutMs: 120_000,
    pollMs: 1_500,
    threads: {
      ...threads.store,
      heartbeat: async () => {
        beats += 1;
      },
    },
  });
  // 120 s of wait: one beat at the start, then one each 30 s.
  assert.ok(beats >= 4 && beats <= 5, `${beats} heartbeats`);
});

test("the waits for an approval end inside the budget of a run's job", () => {
  assert.ok(APPROVAL_TIMEOUT_MS + APPROVAL_APPLYING_TIMEOUT_MS < jobBudgetMs("agent_run"));
  // The reaper spares a run with a heartbeat in the last 3 minutes.
  assert.ok(WAIT_HEARTBEAT_MS <= 60_000, "a waiting run still counts as alive");
});

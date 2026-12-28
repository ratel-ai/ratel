import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuditEntryInput } from "@/lib/agents/audit/store";
import {
  createMemoryApprovalStore,
  createMemoryThreadStore,
} from "@/lib/agents/threads/test-support";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import type { OperationContext } from "@/lib/mcp/registry";
import { getLogger } from "@/lib/platform/logger";
import "./index";
import { agentApprovalOperations } from "./agent-approvals";
import { projectAgentOperations } from "./project-agent";

/** A member asks the project agent in the background through MCP (plan decision private-cards). */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";

const member = (externalUserId: string): McpAuthContext => ({
  kind: "oauth",
  externalUserId,
  userId: externalUserId,
  memberships: [
    {
      organizationId: ORG,
      role: "member",
      organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
    },
  ],
});
const context = (auth: McpAuthContext): OperationContext => ({
  auth,
  projectId: PROJECT,
  organizationId: ORG,
  logger: getLogger("test"),
});
const ana = context(member("user_ana"));
const ben = context(member("user_ben"));
const apiKey = context({
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
});

function setup() {
  const memory = createMemoryThreadStore();
  const approvals = createMemoryApprovalStore();
  const audit: AuditEntryInput[] = [];
  const applied: unknown[] = [];
  const scheduled: string[] = [];
  const invalidated: string[] = [];
  const operations = new Map(
    [
      ...projectAgentOperations({
        store: () => memory.store,
        approvals: () => approvals,
        scheduleRun: (projectId) => scheduled.push(projectId),
        usageByAgent: async () => [],
        checkBudget: async () => ({ allowed: true }) as never,
        invalidate: (projectId) => invalidated.push(projectId),
        now: () => new Date(),
      }),
      ...agentApprovalOperations({
        approvalDeps: (access) => ({
          ...access,
          threads: memory.store,
          approvals,
          audit: {
            async record(entry) {
              audit.push(entry);
              return { ...entry, id: "a", createdAt: new Date() };
            },
          },
          checkApprover: async () => null,
          applyOperation: async (call) => {
            applied.push(call);
            return { ok: true, data: { deleted: true } };
          },
          invalidate: (projectId) => invalidated.push(projectId),
          now: () => new Date(),
        }),
      }),
    ].map((operation) => [operation.id, operation]),
  );
  const run = async (id: string, as: OperationContext, params: Record<string, unknown> = {}) => {
    const operation = operations.get(id);
    assert.ok(operation, id);
    return operation.execute(as, operation.params.parse({ projectId: PROJECT, ...params }));
  };
  return { memory, approvals, audit, applied, scheduled, invalidated, run };
}

test("ask_agent_in_background opens a private thread only its member lists and reads", async () => {
  const { memory, scheduled, run } = setup();
  const asked = (await run("ask_agent_in_background", ana, { text: "Which alert is noisy?" }))
    .data as { threadId: string; started: boolean };
  assert.equal(asked.started, true);
  assert.deepEqual(scheduled, [PROJECT]);
  assert.equal((await memory.store.getThread(asked.threadId))?.privateTo, "user_ana");

  const ids = async (as: OperationContext) =>
    ((await run("list_agent_threads", as)).data as { threads: Array<{ id: string }> }).threads.map(
      (thread) => thread.id,
    );
  assert.deepEqual(await ids(ana), [asked.threadId]);
  assert.deepEqual(await ids(ben), []);
  assert.deepEqual(await ids(apiKey), []);
  for (const as of [ben, apiKey]) {
    await assert.rejects(
      run("get_agent_thread", as, { threadId: asked.threadId }),
      (error: unknown) => error instanceof McpOperationError && error.code === "not_found",
    );
  }
  const read = (await run("get_agent_thread", ana, { threadId: asked.threadId })).data as {
    thread: { private?: boolean };
  };
  assert.equal(read.thread.private, true);
});

test("ask_agent_interactively opens an interactive thread that only its member reads", async () => {
  const { memory, run } = setup();
  const asked = (await run("ask_agent_interactively", ana, { text: "What am I looking at?" }))
    .data as { threadId: string; started: boolean };
  assert.equal(asked.started, true);
  const thread = await memory.store.getThread(asked.threadId);
  assert.equal(thread?.mode, "interactive");
  assert.equal(thread?.privateTo, "user_ana");
  await assert.rejects(
    run("get_agent_thread", ben, { threadId: asked.threadId }),
    (error: unknown) => error instanceof McpOperationError && error.code === "not_found",
  );
  const read = (await run("get_agent_thread", ana, { threadId: asked.threadId })).data as {
    thread: { mode?: string; private?: boolean };
    messages: Array<{ text: string }>;
  };
  assert.equal(read.thread.mode, "interactive");
  assert.equal(read.messages[0]?.text, "What am I looking at?");
});

test("approve_agent_action and deny_agent_action decide a pending approval of the thread", async () => {
  const { memory, approvals, audit, applied, run } = setup();
  const asked = (await run("ask_agent_interactively", ana, { text: "Delete the noisy alert." }))
    .data as { threadId: string };
  const pending = async () =>
    approvals.create({
      threadId: asked.threadId,
      projectId: PROJECT,
      organizationId: ORG,
      runJobId: (await memory.store.getThread(asked.threadId))?.runJobId ?? null,
      operationId: "delete_alert",
      params: { alertId: "a1" },
    });

  const first = await pending();
  const read = (await run("get_agent_thread", ana, { threadId: asked.threadId })).data as {
    approvals: Array<{ id: string; status: string; operationId: string }>;
  };
  assert.deepEqual(
    read.approvals.map((a) => [a.id, a.status, a.operationId]),
    [[first.id, "pending", "delete_alert"]],
  );
  await assert.rejects(
    run("approve_agent_action", ben, { threadId: asked.threadId, approvalId: first.id }),
    (error: unknown) => error instanceof McpOperationError && error.code === "not_found",
  );
  const approved = (
    await run("approve_agent_action", ana, { threadId: asked.threadId, approvalId: first.id })
  ).data as { approval: { status: string } };
  assert.equal(approved.approval.status, "approved");
  assert.equal(applied.length, 1);
  assert.equal(audit[0]?.surface, "interactive");

  const second = await pending();
  const denied = (
    await run("deny_agent_action", ana, { threadId: asked.threadId, approvalId: second.id })
  ).data as { approval: { status: string } };
  assert.equal(denied.approval.status, "denied");
  assert.equal(applied.length, 1);
});

test("a message, a background ask and an interactive ask invalidate the agent's pages; reads do not", async () => {
  const { invalidated, run } = setup();
  const sent = (await run("send_agent_message", ana, { text: "Hello." })).data as {
    threadId: string;
  };
  await run("ask_agent_in_background", ana, { text: "Which alert is noisy?" });
  const mine = (await run("ask_agent_interactively", ana, { text: "What am I looking at?" }))
    .data as { threadId: string };
  assert.deepEqual(invalidated, [PROJECT, PROJECT, PROJECT]);

  await run("list_agent_threads", ana);
  await run("get_agent_thread", ana, { threadId: sent.threadId });
  await assert.rejects(
    run("ask_agent_interactively", ben, { text: "Hi.", threadId: mine.threadId }),
  );
  assert.deepEqual(invalidated, [PROJECT, PROJECT, PROJECT]);
});

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { INVOKE_TOOL_ID } from "@ratel-ai/sdk";
import type { ModelMessage, ToolSet } from "ai";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { approverRefusal } from "@/lib/agents/cards/rights";
import { agentCards } from "@/lib/agents/schema";
import { askAgentInteractively } from "@/lib/agents/threads/actions";
import {
  type ApprovalActionDeps,
  approveAgentAction,
  denyAgentAction,
} from "@/lib/agents/threads/approval-actions";
import {
  type ApprovalStore,
  createDrizzleApprovalStore,
  waitForApproval,
} from "@/lib/agents/threads/approvals";
import { createDrizzleThreadStore, type ThreadStore } from "@/lib/agents/threads/store";
import { messageText } from "@/lib/agents/threads/types";
import { type AgentToolset, buildAgentToolset } from "@/lib/agents/tools/toolset";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { defineOperation } from "@/lib/mcp/registry";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { interactiveRunDeps } from "./interactive";
import type { AgentModel, StepResult } from "./model";
import { type RunDeps, runAgentTurn } from "./run";

/**
 * An interactive run end to end on Postgres, with a fake model (plan decisions
 * floating-agent-interactive and interactive-acts-directly): the answer is in the thread and no
 * card is made; an `act` call waits for the member's approval and runs only once approved.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const USAGE = { inputTokens: 100, outputTokens: 20, cachedTokens: 0 };
const auth: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
};

/** The alerts that `delete_alert` deletes: the data a denial must leave unchanged. */
const alerts = new Set<string>();
const deleteAlert = defineOperation({
  id: "delete_alert",
  domain: "writes",
  title: "Delete alert",
  description: "Delete an alert rule.",
  scope: "project",
  mutates: true,
  params: z.object({ alertId: z.string() }),
  async execute(_ctx, params) {
    return { data: { deleted: alerts.delete(params.alertId) } };
  },
});

let client: PGlite;
let db: ReturnType<typeof getDb>;
let threads: ThreadStore;
let approvals: ApprovalStore;

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  threads = createDrizzleThreadStore(db);
  approvals = createDrizzleApprovalStore(db);
});

after(async () => {
  await client.close();
});

type Step = (input: { messages: ModelMessage[]; tools: ToolSet }) => Promise<StepResult>;

const say =
  (text: string): Step =>
  async () => ({
    text,
    toolCalls: [],
    responseMessages: [{ role: "assistant", content: text }],
    finished: true,
    usage: USAGE,
  });

const invoke =
  (toolId: string, args: Record<string, unknown>): Step =>
  async ({ tools }) => {
    const input = { toolId, args };
    const output = await tools[INVOKE_TOOL_ID]?.execute?.(input, {
      toolCallId: "call-1",
      messages: [],
      context: {},
    });
    return {
      text: "",
      toolCalls: [{ toolCallId: "call-1", toolName: INVOKE_TOOL_ID, input, output }],
      responseMessages: [
        { role: "assistant", content: `called ${toolId}` },
        { role: "user", content: `tool output: ${JSON.stringify(output)}` },
      ],
      finished: false,
      usage: USAGE,
    };
  };

function member(name: string, actor: string) {
  return {
    getSession: async () => ({ user: { id: actor, externalId: actor, name } }),
    findProjectScope: async () => ({ project: { id: PROJECT }, organization: { id: ORG } }),
    enabled: async () => true,
    isRestricted: async () => false,
  };
}

/** Ana asks in interactive mode; the run plays the model's steps on the real stores. */
async function interactiveRun(steps: Step[], whileWaiting?: (threadId: string) => Promise<void>) {
  const asked = await askAgentInteractively(
    { projectId: PROJECT, text: "Clean up the noisy alert." },
    { ...member("Ana", "user_ana"), store: threads, approvals, scheduleRun: () => {} },
  );
  assert.ok(asked.ok);
  const thread = await threads.getThread(asked.threadId);
  assert.ok(thread?.runJobId);
  const runJobId = thread.runJobId;
  const seen: ModelMessage[][] = [];
  const model: AgentModel = {
    async step(input) {
      seen.push([...input.messages]);
      const next = steps.shift();
      if (!next) throw new Error("no more steps");
      return next(input);
    },
    async decide() {
      return { decision: "queue", usage: USAGE };
    },
  };
  const shared = {
    store: threads,
    model,
    models: { cheap: "claude-haiku-5-5", strong: "claude-sonnet-5-5" },
    budgetUsd: 10,
    maxSteps: 8,
    price: () => 0.01,
    track: <T>(_model: string, call: () => Promise<T>) => call(),
    traceId: () => undefined,
  };
  let polled = false;
  const deps: RunDeps = {
    ...shared,
    ...interactiveRunDeps({}, approvals),
    toolset: async (runThread) => {
      const toolset: AgentToolset = await buildAgentToolset(
        {
          auth,
          awaitApproval: (call) =>
            waitForApproval(call, {
              thread: runThread,
              runJobId,
              approvals,
              threads,
              redact: (id, args) => toolset.redactArgs(id, args),
              timeoutMs: 5_000,
              pollMs: 5,
              sleep: async (ms) => {
                if (!polled) {
                  polled = true;
                  await whileWaiting?.(runThread.id);
                }
                await new Promise((resolve) => setTimeout(resolve, ms));
              },
              now: () => Date.now(),
            }),
        },
        {
          operations: () => [deleteAlert],
          evalsEnabled: async () => false,
          repositoriesEnabled: async () => false,
        },
      );
      return toolset;
    },
  };
  const summary = await runAgentTurn(
    { id: runJobId, projectId: PROJECT, payload: { threadId: thread.id } },
    deps,
  );
  return { threadId: thread.id, summary, seen };
}

function approvalDeps(name: string, actor: string, role: string): ApprovalActionDeps {
  return {
    ...member(name, actor),
    threads,
    approvals,
    audit: createDrizzleAuditStore(db),
    // The same check of the approver's right as a card's accept.
    checkApprover: async (call) => {
      const { registry } = await buildAgentToolset(
        { auth },
        {
          operations: () => [deleteAlert],
          evalsEnabled: async () => false,
          repositoriesEnabled: async () => false,
        },
      );
      return approverRefusal(call, { kind: "member", role }, { registry, organization: null });
    },
    applyOperation: async (call) => {
      const { registry } = await buildAgentToolset(
        { auth },
        {
          operations: () => [deleteAlert],
          evalsEnabled: async () => false,
          repositoriesEnabled: async () => false,
        },
      );
      const action = call.action as { operationId: string; params: Record<string, unknown> };
      const result = await dispatchOperation(action.operationId, action.params, { registry, auth });
      return result.ok ? { ok: true, data: result.data } : { ok: false, message: result.message };
    },
    now: () => new Date(),
  };
}

async function cardCount(): Promise<number> {
  return (await db.select({ id: agentCards.id }).from(agentCards)).length;
}

test("an interactive message yields its answer in the thread and no card", async () => {
  const { threadId, summary } = await interactiveRun([say("You look at the Explore page.")]);
  assert.equal(summary.status, "idle");
  const messages = await threads.listMessages(threadId);
  assert.equal(messageText(messages.at(-1) ?? { parts: [] }), "You look at the Explore page.");
  assert.equal(await cardCount(), 0);
});

test("an act call waits for the approval, runs once approved, and is audited as interactive", async () => {
  alerts.add("a1");
  const { threadId, seen } = await interactiveRun(
    [invoke("delete_alert", { alertId: "a1" }), say("Deleted the noisy alert.")],
    async (waiting) => {
      const [pending] = (await approvals.listForThread(waiting)).filter(
        (approval) => approval.status === "pending",
      );
      assert.ok(pending, "a pending approval exists while the run waits");
      assert.ok(alerts.has("a1"), "nothing ran before the approval");
      const approved = await approveAgentAction(
        { projectId: PROJECT, threadId: pending.threadId, approvalId: pending.id },
        approvalDeps("Ana", "user_ana", "member"),
      );
      assert.ok(approved.ok);
    },
  );
  assert.equal(alerts.has("a1"), false);
  const [approval] = await approvals.listForThread(threadId);
  assert.equal(approval?.status, "approved");
  assert.deepEqual(approval?.params, { alertId: "a1" });
  const { rows: entries } = await client.query<Record<string, unknown>>(
    "select surface, approver_id, consent, operation_id, thread_id from agent_audit_entries",
  );
  assert.deepEqual(entries, [
    {
      surface: "interactive",
      approver_id: "user_ana",
      consent: "approval",
      operation_id: "delete_alert",
      thread_id: threadId,
    },
  ]);
  assert.match(JSON.stringify(seen.at(-1)), /deleted/);
  assert.equal(await cardCount(), 0);
});

test("a denied act call leaves the data unchanged and the agent goes on with that fact", async () => {
  alerts.add("a2");
  const { threadId, seen, summary } = await interactiveRun(
    [invoke("delete_alert", { alertId: "a2" }), say("Fine, I left the alert as it is.")],
    async (waiting) => {
      const [pending] = (await approvals.listForThread(waiting)).filter(
        (approval) => approval.status === "pending",
      );
      assert.ok(pending);
      const denied = await denyAgentAction(
        { projectId: PROJECT, threadId: pending.threadId, approvalId: pending.id },
        approvalDeps("Ana", "user_ana", "member"),
      );
      assert.ok(denied.ok);
    },
  );
  assert.equal(summary.status, "idle");
  assert.ok(alerts.has("a2"), "the data is unchanged");
  assert.equal((await approvals.listForThread(threadId))[0]?.status, "denied");
  assert.match(JSON.stringify(seen.at(-1)), /denied it\. It did not run and nothing changed/);
  const messages = await threads.listMessages(threadId);
  assert.equal(messageText(messages.at(-1) ?? { parts: [] }), "Fine, I left the alert as it is.");
  const tool = messages.flatMap((m) => m.parts).find((part) => part.type === "tool");
  assert.equal(tool?.type === "tool" ? tool.status : null, "refused");
});

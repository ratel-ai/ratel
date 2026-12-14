import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fake, type ServeHandle, serve, useRunFakes } from "@ratel-ai/sdk/serve";
import type { MemoryItem } from "@/lib/agents/memory/types";
import { createMemoryThreadStore } from "@/lib/agents/threads/test-support";
import { messageText } from "@/lib/agents/threads/types";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { createProjectAgent, RECALL_CONTEXT, TRIAGE_CONTEXT } from "./agent";
import type { AgentModel } from "./model";
import type { RunDeps } from "./run";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const auth: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: { id: ORG, slug: "acme", effectivePlan: "free" },
};
const USAGE = { inputTokens: 100, outputTokens: 20, cachedTokens: 0 };

const servers: ServeHandle[] = [];
after(() => Promise.all(servers.map((server) => server.close())));

/** A model that answers at once and keeps each system prompt it saw. */
function answeringModel(text: string) {
  const systems: string[] = [];
  const model: AgentModel = {
    async step({ system }) {
      systems.push(system);
      return {
        text,
        toolCalls: [],
        responseMessages: [{ role: "assistant", content: text }],
        finished: true,
        usage: USAGE,
      };
    },
    async decide() {
      return { decision: "queue", usage: USAGE };
    },
  };
  return { model, systems };
}

function memoryItem(id: string, content: string): MemoryItem {
  const at = new Date("2026-12-01T00:00:00Z");
  return {
    id,
    projectId: PROJECT,
    organizationId: ORG,
    scope: "project",
    userId: null,
    kind: "fact",
    content,
    source: "thread",
    sourceId: null,
    sourceThreadId: null,
    findingKey: null,
    signal: null,
    confidence: 0.9,
    authorId: "user_1",
    authorName: null,
    expiresAt: null,
    createdAt: at,
    updatedAt: at,
  };
}

async function setup(model: AgentModel, overrides: Partial<RunDeps> = {}) {
  const memory = createMemoryThreadStore();
  const deps: RunDeps = {
    store: memory.store,
    model,
    toolset: () =>
      buildAgentToolset({ auth }, { operations: () => [], evalsEnabled: async () => false }),
    models: { cheap: "claude-haiku-5-5", strong: "claude-sonnet-5-5" },
    budgetUsd: 10,
    maxSteps: 8,
    price: () => 0.01,
    track: (_model, call) => call(),
    traceId: () => undefined,
    ...overrides,
  };
  const posted = await memory.store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "user_1",
    text: "what do you remember about checkout?",
  });
  assert.ok(posted.runJobId);
  const job = { id: posted.runJobId, projectId: PROJECT, payload: { threadId: posted.threadId } };
  return { ...memory, deps, job, threadId: posted.threadId };
}

/** Run `fn` as one run of a sandbox server, with these tool modes. */
async function inRun(tools: Record<string, { mode: string }>, fn: () => Promise<unknown>) {
  const server = await serve(async () => fn(), { port: 0, host: "127.0.0.1" });
  servers.push(server);
  const response = await fetch(`http://127.0.0.1:${server.port}/ratel/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ v: 1, runId: "run-1", input: {}, params: {}, tools, fixtures: [] }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()) as { toolCalls: Array<{ name: string; mode: string }> };
}

test("outside a sandbox run, the agent recalls its memory through the given function", async () => {
  const { model, systems } = answeringModel("Checkout fails on retries.");
  const recalled: string[] = [];
  const { store, deps, job, threadId } = await setup(model, {
    recall: async ({ query }) => {
      recalled.push(query);
      return [memoryItem("m-1", "Checkout retries twice.")];
    },
  });

  const summary = await createProjectAgent(deps).runTurn(job);

  assert.equal(summary.status, "idle");
  assert.deepEqual(recalled, ["what do you remember about checkout?"]);
  assert.match(systems[0] ?? "", /\[memory:m-1\].*Checkout retries twice\./);
  const messages = await store.listMessages(threadId);
  assert.equal(messageText(messages.at(-1) ?? { parts: [] }), "Checkout fails on retries.");
});

test("in a sandbox run, the memory recall is a context function that the run's fake answers", async () => {
  const { model, systems } = answeringModel("Checkout fails on retries.");
  let realRecall = false;
  const { deps, job } = await setup(model, {
    recall: async () => {
      realRecall = true;
      return [];
    },
  });

  const response = await inRun({ [RECALL_CONTEXT]: { mode: "simulated" } }, async () => {
    useRunFakes([fake(RECALL_CONTEXT, [memoryItem("m-fake", "A fake memory.")])]);
    return createProjectAgent(deps).runTurn(job);
  });

  assert.equal(realRecall, false, "a simulated context function never runs for real");
  assert.match(systems[0] ?? "", /\[memory:m-fake\].*A fake memory\./);
  assert.deepEqual(
    response.toolCalls.map((call) => [call.name, call.mode]),
    [[RECALL_CONTEXT, "simulated"]],
  );
});

test("in a sandbox run, a routine's triage is a context function too", async () => {
  const { model } = answeringModel("unused");
  let realTriage = false;
  const { deps, job, store, threadId } = await setup(model, {
    triage: async () => {
      realTriage = true;
      return null;
    },
  });

  const response = await inRun({ [TRIAGE_CONTEXT]: { mode: "simulated" } }, async () => {
    useRunFakes([fake(TRIAGE_CONTEXT, { system: "triage", quiet: "All is well." })]);
    return createProjectAgent(deps).runTurn(job);
  });

  assert.equal(realTriage, false);
  assert.deepEqual(
    response.toolCalls.map((call) => call.name),
    [TRIAGE_CONTEXT],
  );
  const messages = await store.listMessages(threadId);
  assert.equal(messageText(messages.at(-1) ?? { parts: [] }), "All is well.");
});

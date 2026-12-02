import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryThreadStore } from "@/lib/agents/threads/test-support";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import type { OperationContext } from "@/lib/mcp/registry";
import { getLogger } from "@/lib/platform/logger";
import "./index";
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
  const scheduled: string[] = [];
  const operations = new Map(
    projectAgentOperations({
      store: () => memory.store,
      enabled: async () => true,
      scheduleRun: (projectId) => scheduled.push(projectId),
      usageByAgent: async () => [],
      checkBudget: async () => ({ allowed: true }) as never,
      now: () => new Date(),
    }).map((operation) => [operation.id, operation]),
  );
  const run = async (id: string, as: OperationContext, params: Record<string, unknown> = {}) => {
    const operation = operations.get(id);
    assert.ok(operation, id);
    return operation.execute(as, operation.params.parse({ projectId: PROJECT, ...params }));
  };
  return { memory, scheduled, run };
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

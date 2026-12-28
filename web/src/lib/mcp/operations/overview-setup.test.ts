import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card } from "@/lib/agents/cards/types";
import type { PostMessageInput } from "@/lib/agents/threads/store";
import {
  createMemoryApprovalStore,
  createMemoryThreadStore,
} from "@/lib/agents/threads/test-support";
import type { McpAuthContext } from "@/lib/mcp/auth";
import type { OperationContext } from "@/lib/mcp/registry";
import { getLogger } from "@/lib/platform/logger";
import { assembleOperations } from "./index";
import { overviewSetupOperations } from "./overview-setup";

/** A member works on the Overview's cards through MCP, as on the console. */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const CARD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const auth: McpAuthContext = {
  kind: "oauth",
  externalUserId: "user_ana",
  userId: "user_ana",
  memberships: [
    {
      organizationId: ORG,
      role: "member",
      organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
    },
  ],
};
const ctx: OperationContext = {
  auth,
  projectId: PROJECT,
  organizationId: ORG,
  logger: getLogger("test"),
};

function setup() {
  const memory = createMemoryThreadStore();
  const posted: PostMessageInput[] = [];
  const invalidated: string[] = [];
  const operation = overviewSetupOperations({
    store: () => ({
      ...memory.store,
      postMessage: async (input) => {
        posted.push(input);
        return memory.store.postMessage(input);
      },
    }),
    approvals: () => createMemoryApprovalStore(),
    cards: () => ({
      getCard: async (_projectId, id) =>
        id === CARD ? ({ id, projectId: PROJECT, status: "open", privateTo: null } as Card) : null,
    }),
    scheduleRun: () => {},
    invalidate: (projectId) => invalidated.push(projectId),
  }).find((entry) => entry.id === "ask_overview");
  assert.ok(operation);
  const run = (params: Record<string, unknown>) =>
    operation.execute(ctx, operation.params.parse({ projectId: PROJECT, ...params }));
  return { run, posted, invalidated };
}

test("ask_overview: a reply on a card starts a private run that replaces it", async () => {
  const { run, posted, invalidated } = setup();
  const result = await run({ text: "Make it 5%", replace: CARD });
  assert.deepEqual(invalidated, [PROJECT], "the ask invalidates the agent's pages");
  const data = result.data as { threadId: string; started: boolean };
  assert.equal(data.started, true);
  assert.deepEqual(posted[0]?.overview, { cards: [CARD], replace: CARD });
  assert.equal(posted[0]?.privateTo, "user_ana");
  assert.match(String(result.hint), /list_agent_cards/);
});

test("ask_overview is listed with the agent tools, never in the Project Agent's own toolset", () => {
  const ids = (projectAgentToolset: boolean) =>
    assembleOperations({ projectAgentToolset }).map(({ id }) => id);
  assert.ok(ids(false).includes("ask_overview"));
  assert.ok(!ids(true).includes("ask_overview"));
});

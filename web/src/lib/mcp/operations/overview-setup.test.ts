import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card } from "@/lib/agents/cards/types";
import type { PostMessageInput } from "@/lib/agents/threads/store";
import {
  createMemoryApprovalStore,
  createMemoryThreadStore,
} from "@/lib/agents/threads/test-support";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import type { OperationContext } from "@/lib/mcp/registry";
import { getLogger } from "@/lib/platform/logger";
import "./index";
import { overviewSetupOperations } from "./overview-setup";

/** A member works on the Overview's cards through MCP (`overviewSetup`), as on the console. */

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

function setup(enabled = true) {
  const memory = createMemoryThreadStore();
  const posted: PostMessageInput[] = [];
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
    enabled: async () => enabled,
    scheduleRun: () => {},
  }).find((entry) => entry.id === "ask_overview");
  assert.ok(operation);
  const run = (params: Record<string, unknown>) =>
    operation.execute(ctx, operation.params.parse({ projectId: PROJECT, ...params }));
  return { run, posted };
}

test("ask_overview: a reply on a card starts a private run that replaces it", async () => {
  const { run, posted } = setup();
  const result = await run({ text: "Make it 5%", replace: CARD });
  const data = result.data as { threadId: string; started: boolean };
  assert.equal(data.started, true);
  assert.deepEqual(posted[0]?.overview, { cards: [CARD], replace: CARD });
  assert.equal(posted[0]?.privateTo, "user_ana");
  assert.match(String(result.hint), /list_agent_cards/);
});

test("ask_overview with the switch off for the caller is refused", async () => {
  const { run, posted } = setup(false);
  await assert.rejects(run({ text: "hi" }), McpOperationError);
  assert.equal(posted.length, 0);
});

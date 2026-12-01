import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryThreadStore } from "@/lib/agents/threads/test-support";
import { sendUserAgentMessage, type UserAgentActionDeps, type UserAgentCaller } from "./actions";
import { withinReach } from "./identity";
import { userAgentSystemPrompt } from "./prompt";

/**
 * A User Agent thread from a Slack DM reaches the organization of that workspace only, as its
 * answer goes there. Through MCP the User Agent reaches every organization of its user.
 */

const ORG_A = "22222222-2222-4222-8222-222222222222";
const ORG_B = "66666666-6666-4666-8666-666666666666";
const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const membership = (id: string, slug: string) => ({
  organizationId: id,
  role: "member",
  organization: { id, slug, effectivePlan: "pro" },
});
const BOTH = [membership(ORG_A, "acme"), membership(ORG_B, "globex")];

function deps(): UserAgentActionDeps & {
  store: ReturnType<typeof createMemoryThreadStore>["store"];
} {
  const memory = createMemoryThreadStore();
  return {
    store: memory.store,
    enabledMemberships: async (caller) => [...caller.memberships],
    homeProject: async (ids) =>
      ids.includes(ORG_A) ? { projectId: PROJECT_A, organizationId: ORG_A } : null,
    scheduleRun: () => {},
  };
}

const mcpCaller: UserAgentCaller = {
  userId: "ext_ada",
  externalUserId: "ext_ada",
  name: "Ada",
  memberships: BOTH,
};
const dmCaller: UserAgentCaller = {
  ...mcpCaller,
  memberships: [membership(ORG_A, "acme")],
  reachOrganizationId: ORG_A,
};

test("a run of a DM thread reaches the workspace's organization only; an MCP thread reaches all", async () => {
  const d = deps();
  const fromDm = await sendUserAgentMessage({ text: "spend?" }, dmCaller, d);
  const fromMcp = await sendUserAgentMessage({ text: "spend?" }, mcpCaller, d);
  assert.ok(fromDm.ok && fromMcp.ok);
  const dmThread = await d.store.getThread(fromDm.threadId);
  const mcpThread = await d.store.getThread(fromMcp.threadId);
  assert.equal(dmThread?.reachOrganizationId, ORG_A);
  assert.equal(mcpThread?.reachOrganizationId, null);

  // What the run's identity gets (user-agent/wiring.ts): the user's memberships, within reach.
  assert.deepEqual(
    withinReach(BOTH, dmThread as { reachOrganizationId: string | null }).map(
      (m) => m.organizationId,
    ),
    [ORG_A],
  );
  assert.deepEqual(
    withinReach(BOTH, mcpThread as { reachOrganizationId: string | null }).map(
      (m) => m.organizationId,
    ),
    [ORG_A, ORG_B],
  );
});

test("a DM does not continue a thread that reaches more than its workspace", async () => {
  const d = deps();
  const fromMcp = await sendUserAgentMessage({ text: "spend?" }, mcpCaller, d);
  assert.ok(fromMcp.ok);
  const continued = await sendUserAgentMessage(
    { text: "and globex?", threadId: fromMcp.threadId },
    dmCaller,
    d,
  );
  assert.deepEqual(continued, { ok: false, error: "This thread does not exist." });
});

test("the prompt of a DM run says its limit, and names the organization", () => {
  assert.match(
    userAgentSystemPrompt("", { slug: "acme" }),
    /organization acme\. Here you reach that organization only/,
  );
  assert.doesNotMatch(userAgentSystemPrompt(""), /Slack DM in the workspace/);
});

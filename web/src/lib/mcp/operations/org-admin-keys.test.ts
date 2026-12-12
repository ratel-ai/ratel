import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import type { OperationContext } from "@/lib/mcp/registry";

const savedComposition = process.env.RATEL_COMPOSITION;
process.env.RATEL_COMPOSITION = "oss";
// The next test file in this process sees the environment as this one found it.
after(() => {
  if (savedComposition === undefined) delete process.env.RATEL_COMPOSITION;
  else process.env.RATEL_COMPOSITION = savedComposition;
});
const { LOCAL_ORGANIZATION_ID } = await import("@/lib/adapters/oss/session");
const { editionKeysActAsAdmin } = await import("./repositories");
const { agentSlackOperations } = await import("./agent-slack");

/**
 * A project key is no organization admin over MCP (ADR-0027, RTL-1075). The operations that need
 * one (repository link, unlink and setup, the Ratel Cloud switch, the agent's card channel and its
 * system routines) refuse it; their own tests show each refusal.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const organization = { id: LOCAL_ORGANIZATION_ID, slug: "local", effectivePlan: "oss" };
const FULL_KEY: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization,
};
const person = (role: "admin" | "member"): McpAuthContext => ({
  kind: "oauth",
  externalUserId: `ext-${role}`,
  userId: `user-${role}`,
  memberships: [{ organizationId: LOCAL_ORGANIZATION_ID, role, organization }],
});

test("the open-source edition lets no project key act as an organization admin", async () => {
  assert.equal(await editionKeysActAsAdmin(LOCAL_ORGANIZATION_ID), false);
});

test("set_agent_slack_channel takes an admin or the Project Agent, never a project key", async () => {
  const isAdmin = async (auth: McpAuthContext) => {
    let check: (() => Promise<boolean>) | undefined;
    const ops = agentSlackOperations({
      enabled: async () => true,
      channelDeps: (_access, admin) => {
        check = admin;
        throw new Error("stop: only the admin check is read here");
      },
    });
    const op = ops.find((o) => o.id === "set_agent_slack_channel");
    assert.ok(op);
    const ctx = {
      auth,
      projectId: PROJECT,
      organizationId: LOCAL_ORGANIZATION_ID,
    } as unknown as OperationContext;
    await op.execute(ctx, { projectId: PROJECT, channelId: null } as never).catch(() => {});
    assert.ok(check, "the operation asked for its admin check");
    return check();
  };
  assert.equal(await isAdmin(FULL_KEY), false);
  assert.equal(await isAdmin(person("member")), false);
  assert.equal(await isAdmin(person("admin")), true);
  assert.equal(
    await isAdmin({ kind: "project-agent", projectId: PROJECT, organization } as McpAuthContext),
    true,
  );
});

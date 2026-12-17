import assert from "node:assert/strict";
import { test } from "node:test";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { type ConfigOverride, resolveConfig } from "@/config";
import { OSS_EDITION } from "@/lib/composition/ports";
import type { CoreFlag, FeatureFlagsPort } from "@/lib/contracts/feature-flags";
import type { FeatureFlagDeps } from "@/lib/platform/experimental-features";
import type { McpAuthContext } from "./auth";
import { agentToolCount, agentToolCountFor, buildRequestRegistry } from "./operations";
import { createRatelMcpServer } from "./server";
import { SingleMessageTransport } from "./transport";

/**
 * The Integrations and MCP pages state how many tools an agent gets. That number is the
 * server's own tools/list for the same flags, not the flag-off count: with
 * `RATEL_EXPERIMENTAL_FEATURES=1` the eval, agent and prompt tools are listed too.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SUBJECT = { organizationId: "org-1", projectId: PROJECT };

/** The open-source edition's flag decisions for these settings, no edition port. */
function oss(override: ConfigOverride = {}): Partial<FeatureFlagDeps> {
  return { config: resolveConfig({ override }), edition: OSS_EDITION, port: undefined };
}

/** How many tools the MCP server lists to a project key with these switches. */
async function listedTools(options: Parameters<typeof buildRequestRegistry>[0]): Promise<number> {
  const auth: McpAuthContext = {
    kind: "api-key",
    projectId: PROJECT,
    apiKeyId: "key-1",
    scopes: ["*"],
    organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
  };
  const server = createRatelMcpServer({
    auth,
    registry: buildRequestRegistry(options),
    describeCaller: async () => ({ projectId: PROJECT }),
  });
  const transport = new SingleMessageTransport();
  await server.connect(transport);
  const message: JSONRPCMessage = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
  const [reply] = (await transport.handle(message)) as unknown as [
    { result: { tools: unknown[] } },
  ];
  await server.close();
  return reply.result.tools.length;
}

test("with every switch off, the page's count is the flag-off tools/list", async () => {
  // sentimentAnalysis is on by default in OSS: off here, as every other switch.
  const count = await agentToolCountFor(SUBJECT, oss({ flags: { sentimentAnalysis: false } }));
  assert.equal(count, agentToolCount());
  assert.equal(count, await listedTools({}));
});

test("RATEL_EXPERIMENTAL_FEATURES=1 counts the tools its switches add, not those of the opt-in features", async () => {
  // D4: evals and agents need settings of their own, so only their own FF_* turns them on.
  const count = await agentToolCountFor(SUBJECT, oss({ experimentalFeatures: true }));
  const listed = await listedTools({
    sessionIssues: true,
    issueArchive: true,
    fixRequests: true,
    rootCauses: true,
  });
  assert.equal(count, listed);
  assert.ok(count > agentToolCount(), `${count} is more than the flag-off ${agentToolCount()}`);
});

test("one switch on adds only its own tools", async () => {
  const count = await agentToolCountFor(
    SUBJECT,
    oss({ flags: { evals: true, sentimentAnalysis: false } }),
  );
  assert.equal(count, await listedTools({ evals: true }));
});

test("sentimentAnalysis, on by default in OSS, adds get_root_causes", async () => {
  const count = await agentToolCountFor(SUBJECT, oss());
  assert.equal(count, await listedTools({ rootCauses: true }));
  assert.equal(count, agentToolCount() + 1);
});

test("the edition decides each switch for the page's subject", async () => {
  const asked: { flag: CoreFlag; projectId?: string; organizationId?: string }[] = [];
  const port: FeatureFlagsPort = {
    enabled: async (flag, subject) => {
      asked.push({ flag, ...subject });
      return flag === "evals";
    },
  };
  const count = await agentToolCountFor(SUBJECT, {
    config: resolveConfig({ override: {} }),
    edition: "Ratel",
    port,
  });
  assert.equal(count, await listedTools({ evals: true }));
  assert.ok(asked.every((call) => call.organizationId === "org-1" && call.projectId === PROJECT));
});

test("a failed decision counts the tools as off", async () => {
  const port: FeatureFlagsPort = {
    enabled: async () => {
      throw new Error("flag service down");
    },
  };
  const count = await agentToolCountFor(SUBJECT, {
    config: resolveConfig({ override: {} }),
    edition: "Ratel",
    port,
  });
  assert.equal(count, agentToolCount());
});

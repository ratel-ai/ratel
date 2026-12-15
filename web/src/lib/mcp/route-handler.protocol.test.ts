import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { createMcpRouteHandler, type McpRouteDeps } from "@/lib/mcp/route-handler";
import { createTokenBucketRateLimiter } from "@/lib/platform/rate-limit";

/**
 * What a client is told of the server, over the real POST /api/mcp handler: initialize and
 * resources/list against a fixture, and nothing that depends on what the client says it can show.
 */
const auth: McpAuthContext = {
  kind: "api-key",
  projectId: "11111111-1111-4111-8111-111111111111",
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

const PINNED_TOOLS: unknown[] = JSON.parse(
  readFileSync(new URL("./__fixtures__/tools-list.json", import.meta.url), "utf8"),
);

const deps: McpRouteDeps = {
  authenticate: async () => ({ ok: true, auth }),
  credentialLimiter: createTokenBucketRateLimiter({ limitPerMinute: 20, burst: 40 }),
  perKeyLimiter: createTokenBucketRateLimiter({ limitPerMinute: 60, burst: 120 }),
  projectLimiter: createTokenBucketRateLimiter({ limitPerMinute: 180, burst: 300 }),
  organizationLimiter: createTokenBucketRateLimiter({ limitPerMinute: 300, burst: 450 }),
  globalLimiter: createTokenBucketRateLimiter({ limitPerMinute: 600, burst: 900 }),
  trackServerEvent: (async () => undefined) as never,
  launchAccess: async () => true,
};

async function call(method: string, params: unknown = {}, headers: Record<string, string> = {}) {
  const response = await createMcpRouteHandler(deps)(
    new Request("https://cloud.ratel.sh/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer rtl_test",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  return { response, body: await response.json() };
}

const INITIALIZE = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "test-client", version: "1.0.0" },
};

/** As Claude Desktop initializes (its log, through mcp-remote 0.16.6): it can show interactive views. */
const INITIALIZE_WITH_UI = {
  protocolVersion: "2025-11-25",
  capabilities: {
    roots: { listChanged: true },
    extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
  },
  clientInfo: { name: "local-agent-mode-ratel-local (via mcp-remote 0.16.6)", version: "1.0.0" },
};

/**
 * initialize and resources/list. tools/list is pinned by tools-list.json.
 * Regenerate deliberately with `UPDATE_MCP_PROTOCOL_FIXTURE=1` and review the diff.
 */
const FIXTURE = new URL("./__fixtures__/protocol.json", import.meta.url);

test("initialize, tools/list and resources/list are pinned", async () => {
  const initialize = (await call("initialize", INITIALIZE)).body;
  const resourcesList = (await call("resources/list")).body;
  const tools = (await call("tools/list")).body.result.tools;

  if (process.env.UPDATE_MCP_PROTOCOL_FIXTURE === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ initialize, resourcesList }, null, 2)}\n`);
    return;
  }
  const pinned = JSON.parse(readFileSync(FIXTURE, "utf8"));
  assert.deepEqual(initialize, pinned.initialize);
  assert.deepEqual(resourcesList, pinned.resourcesList);
  assert.deepEqual(tools, PINNED_TOOLS);
});

test("a tool's result is its text and structuredContent alone, with no _meta", async () => {
  // get_flag_status answers without a database.
  const { body } = await call("tools/call", { name: "get_flag_status", arguments: {} });
  assert.deepEqual(body.result, {
    content: [{ type: "text", text: JSON.stringify(body.result.structuredContent, null, 2) }],
    structuredContent: body.result.structuredContent,
  });
});

test("a client that can show interactive views gets the same server: body, headers and no session id", async () => {
  const pinned = JSON.parse(readFileSync(FIXTURE, "utf8"));
  const plain = await call("initialize", { ...INITIALIZE_WITH_UI, capabilities: {} });
  const ui = await call("initialize", INITIALIZE_WITH_UI);
  assert.deepEqual(ui.body, plain.body, "the extension changes nothing");
  assert.equal(ui.body.result.instructions, pinned.initialize.result.instructions);
  assert.deepEqual(
    ui.body.result.capabilities,
    pinned.initialize.result.capabilities,
    "tools only",
  );
  assert.deepEqual([...ui.response.headers.entries()], [["content-type", "application/json"]]);
});

test("a session id that an earlier release gave for its views changes nothing", async () => {
  const session = { "mcp-session-id": "ratel-views-00000000-0000-4000-8000-000000000000" };
  const { response, body } = await call("tools/list", {}, session);
  assert.deepEqual(body.result.tools, PINNED_TOOLS);
  assert.deepEqual([...response.headers.entries()], [["content-type", "application/json"]]);
  const result = (await call("tools/call", { name: "get_flag_status", arguments: {} }, session))
    .body.result;
  assert.equal(result.content.length, 1);
  assert.equal(result._meta, undefined);
});

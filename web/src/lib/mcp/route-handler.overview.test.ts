import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { createMcpRouteHandler } from "@/lib/mcp/route-handler";
import { createTokenBucketRateLimiter } from "@/lib/platform/rate-limit";

/** What a client is told of the Overview. */

const auth: McpAuthContext = {
  kind: "api-key",
  projectId: "11111111-1111-4111-8111-111111111111",
  apiKeyId: "k1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};
const TOOLS = [
  "get_overview",
  "change_overview_layout",
  "list_overview_changes",
  "undo_overview_change",
  "restore_overview_layout",
];

async function call(method: string) {
  const limiter = () => createTokenBucketRateLimiter({ limitPerMinute: 600, burst: 900 });
  const handler = createMcpRouteHandler({
    authenticate: async () => ({ ok: true, auth }),
    credentialLimiter: limiter(),
    perKeyLimiter: limiter(),
    projectLimiter: limiter(),
    organizationLimiter: limiter(),
    globalLimiter: limiter(),
    trackServerEvent: (async () => undefined) as never,
    launchAccess: async () => true,
  });
  const response = await handler(
    new Request("https://cloud.ratel.sh/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer rtl_test" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }),
    }),
  );
  return (await response.json()) as {
    error?: unknown;
    result: {
      isError?: boolean;
      tools: {
        name: string;
        inputSchema: { properties: { widget: { enum?: string[] } } };
        annotations: { readOnlyHint?: boolean };
      }[];
    };
  };
}

test("the tools are listed, with the widgets", async () => {
  const { tools } = (await call("tools/list")).result;
  const named = (name: string) => tools.find((tool) => tool.name === name);
  for (const tool of TOOLS) assert.ok(named(tool), tool);
  assert.equal(named("list_overview_changes")?.annotations.readOnlyHint, true);
  for (const tool of ["undo_overview_change", "restore_overview_layout"])
    assert.equal(named(tool)?.annotations.readOnlyHint, false);
  assert.equal(named("get_overview")?.annotations.readOnlyHint, true);
  assert.equal(named("change_overview_layout")?.annotations.readOnlyHint, false);
  assert.deepEqual(named("get_overview")?.inputSchema.properties.widget.enum, [
    "metrics",
    "topology",
    "health",
    "attention",
    "alerts",
    // Every widget there is: whether it is offered is decided per project.
    "tasks",
  ]);
});

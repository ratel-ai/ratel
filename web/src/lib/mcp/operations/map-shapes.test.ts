import assert from "node:assert/strict";
import { test } from "node:test";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { buildMcpAppCatalog } from "@/lib/mcp/apps/catalog";
import { VIEW_META_KEY } from "@/lib/mcp/apps/types";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { buildRegistry } from "@/lib/mcp/registry";
import { createRatelMcpServer } from "@/lib/mcp/server";
import { SingleMessageTransport } from "@/lib/mcp/transport";
import { MAP_SHAPES_TOOL, mapShapesOperations } from "./map-shapes";

/**
 * A view draws a map (the console's GeographyChart) with shapes it asks for when it draws one,
 * instead of carrying both atlases in every view's HTML.
 */
const auth: McpAuthContext = {
  kind: "api-key",
  projectId: "11111111-1111-4111-8111-111111111111",
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

const registry = buildRegistry(mapShapesOperations());
// One published view that binds only whoami: the server registers app-only tools when it has views.
const catalog = buildMcpAppCatalog(
  [
    {
      view: "dashboard",
      html: "<!doctype html><html><head></head></html>",
      bindings: [{ tool: "whoami" }],
    },
  ],
  new Set(["whoami", ...registry.keys()]),
);

async function send(views: boolean, method: string, params: Record<string, unknown>) {
  const server = createRatelMcpServer({
    auth,
    registry,
    describeCaller: async () => ({ projectId: auth.kind === "api-key" ? auth.projectId : "" }),
    ...(views ? { apps: catalog, clientRendersViews: true } : {}),
  });
  const transport = new SingleMessageTransport();
  await server.connect(transport);
  const [response] = (await transport.handle({
    jsonrpc: "2.0",
    id: 1,
    method,
    params,
  } as JSONRPCMessage)) as unknown as Array<{
    result: Record<string, unknown>;
  }>;
  await server.close();
  return response.result;
}

test("with views, the map shapes come to the view alone: the tool is app-only and the shapes ride in _meta", async () => {
  const listed = (await send(true, "tools/list", {})) as {
    tools: Array<{ name: string; _meta?: Record<string, unknown> }>;
  };
  const tool = listed.tools.find((entry) => entry.name === MAP_SHAPES_TOOL);
  assert.deepEqual(tool?._meta?.ui, { visibility: ["app"] });

  for (const [map, objects] of [
    ["us-states", "states"],
    ["world-countries", "countries"],
  ] as const) {
    const result = (await send(true, "tools/call", {
      name: MAP_SHAPES_TOOL,
      arguments: { map },
    })) as {
      content: Array<{ text: string }>;
      _meta?: Record<string, { type?: string; objects?: Record<string, unknown> }>;
    };
    const topology = result._meta?.[VIEW_META_KEY];
    assert.equal(topology?.type, "Topology", map);
    assert.ok(topology?.objects?.[objects], `${map} has its ${objects}`);
    assert.ok(result.content[0].text.length < 200, "the shapes are not in what a model would read");
  }
});

test("without views, there is no map shapes tool", async () => {
  const listed = (await send(false, "tools/list", {})) as { tools: Array<{ name: string }> };
  assert.equal(
    listed.tools.some((entry) => entry.name === MAP_SHAPES_TOOL),
    false,
  );
});

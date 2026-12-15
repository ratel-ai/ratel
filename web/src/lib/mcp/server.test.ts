import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { McpAuthContext } from "./auth";
import { agentToolCount, assembleOperations } from "./operations";
import { buildRegistry, type McpOperation } from "./registry";
import { createRatelMcpServer } from "./server";
import { SingleMessageTransport } from "./transport";

/**
 * The whole registry through the server, without a database: what each tool is listed as, what it is
 * handed and how its answer is serialized: the payload as text and as structuredContent.
 */
function toolResult(payload: unknown, isError: boolean) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

const PROJECT = "11111111-1111-4111-8111-111111111111";
const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

/** Each real operation, its execute swapped for one that records that it ran. */
function spiedRegistry() {
  const ran = new Set<string>();
  const operations = assembleOperations().map(
    (operation): McpOperation => ({
      ...operation,
      async execute() {
        ran.add(operation.id);
        return { data: { id: operation.id, rows: [1, 2] }, hint: "next" };
      },
    }),
  );
  return { registry: buildRegistry(operations), operations, ran };
}

async function send(server: ReturnType<typeof createRatelMcpServer>, message: JSONRPCMessage) {
  const transport = new SingleMessageTransport();
  await server.connect(transport);
  try {
    return await transport.handle(message);
  } finally {
    await server.close();
  }
}

test("every operation is one tool, and its answer is the payload as text and structuredContent", async () => {
  const { registry, operations, ran } = spiedRegistry();
  const make = () =>
    createRatelMcpServer({ auth, registry, describeCaller: async () => ({ projectId: PROJECT }) });

  const listed = (
    await send(make(), { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
  )[0] as unknown as { result: { tools: { name: string; _meta?: Record<string, unknown> }[] } };
  const names = new Set(listed.result.tools.map((tool) => tool.name));
  for (const tool of listed.result.tools)
    assert.equal(tool._meta?.ui, undefined, `${tool.name} carries no ui _meta`);
  assert.equal(names.size, operations.length + 1, "every operation, and whoami");

  for (const operation of operations) {
    const [reply] = await send(make(), {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: operation.id, arguments: { projectId: PROJECT } },
    });
    const result = (reply as unknown as { result: Record<string, unknown> }).result;
    if (result.isError) {
      // Its params need more than a project: refused before it ran, by the SDK's input check
      // (its own text, no structuredContent) or by dispatch.
      assert.equal(ran.has(operation.id), false);
      assert.equal(result._meta, undefined);
      if (result.structuredContent !== undefined)
        assert.deepEqual(
          result,
          toolResult(result.structuredContent, true),
          `${operation.id}: refusal`,
        );
      continue;
    }
    const payload = {
      ok: true,
      operation_id: operation.id,
      data: { id: operation.id, rows: [1, 2] },
      hint: "next",
    };
    assert.deepEqual(result, toolResult(payload, false), operation.id);
  }
  // Many tools need more than a project (an id, a text: most agent tools do), so a third is the floor.
  assert.ok(
    ran.size >= operations.length / 3,
    `at least a third of the tools ran with just a project (${ran.size} of ${operations.length})`,
  );
});

test("the Integrations page's tool count is the length of tools/list", async () => {
  const { registry } = spiedRegistry();
  const server = createRatelMcpServer({
    auth,
    registry,
    describeCaller: async () => ({ projectId: PROJECT }),
  });
  const listed = (
    await send(server, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
  )[0] as unknown as { result: { tools: unknown[] } };
  assert.equal(agentToolCount(), listed.result.tools.length);
  const pinned = JSON.parse(
    readFileSync(new URL("./__fixtures__/tools-list.json", import.meta.url), "utf8"),
  ) as unknown[];
  assert.equal(agentToolCount(), pinned.length);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CLIENT_ONLY_REPO,
  PYTHON_REPO,
  REGISTRY_REPO,
  serversOf,
  TS_FRAMEWORKS_REPO,
  TS_SDK_REPO,
} from "../fixtures";

test("the official TypeScript SDK: one server with the facts of its entry point and of the files around it", () => {
  assert.deepEqual(serversOf(TS_SDK_REPO), [
    {
      folder: "apps/docs",
      language: "typescript",
      entryPoint: "apps/docs/src/server.ts",
      name: "acme-docs",
      packageName: "docs-mcp",
      framework: "mcp-sdk",
      transports: ["http"],
      tools: [
        { name: "read_page", description: "Read one page." },
        { name: "search_docs", description: "Search the docs." },
      ],
      possibleTools: [],
      dynamicTools: false,
      dockerfilePath: "apps/docs/Dockerfile",
    },
  ]);
});

test("a server that registers from a registry: the definitions of its project are its possible tools", () => {
  const [server, ...rest] = serversOf(REGISTRY_REPO);
  assert.equal(rest.length, 0);
  assert.equal(server.name, null, "the name is a call, so the code does not show it");
  assert.equal(server.packageName, "platform");
  assert.equal(server.dynamicTools, true);
  assert.deepEqual(server.tools, [{ name: "whoami", description: "Who calls." }]);
  assert.deepEqual(server.possibleTools, ["get_trace", "list_traces"]);
});

test("each TypeScript framework gives its name, tools and transport", () => {
  assert.deepEqual(summary(serversOf(TS_FRAMEWORKS_REPO)), [
    ["handler", "mcp-handler", "dice", ["roll_dice"], ["http"]],
    ["low", "mcp-sdk", "low-level", ["create_order"], ["stdio"]],
    ["mastra", "mastra-mcp", "Mastra One", ["weatherTool", "daily"], ["stdio"]],
    ["prefect", "fastmcp", "prefect-one", ["sum"], ["http"]],
    ["punkpeye", "fastmcp", "Fast One", ["add"], ["http"]],
    ["v2", "mcp-sdk", "v2-server", ["add"], ["stdio"]],
  ]);
});

test("the Python SDK and FastMCP: tools of a file that imports the server count", () => {
  const servers = serversOf(PYTHON_REPO);
  assert.deepEqual(summary(servers), [
    ["fast", "fastmcp", "fast-py", ["greet", "later"], []],
    ["low", "mcp-sdk", "low-py", ["lookup"], []],
    ["v1", "mcp-sdk", "orders", ["refund_order", "find-order"], ["http"]],
    ["v2", "mcp-sdk", "Bookshop", ["search_books"], ["stdio"]],
  ]);
  assert.deepEqual(servers[2].tools, [
    { name: "refund_order", description: "Refund an order once." },
    { name: "find-order", description: "Find an order." },
  ]);
  assert.equal(servers[2].packageName, "orders-mcp");
});

test("a repository that only uses an MCP client, or only writes about a server, has no server", () => {
  assert.deepEqual(serversOf(CLIENT_ONLY_REPO), []);
});

test("two servers of one folder keep their own tools, and one server built in two files is one", () => {
  const sdk = 'import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";\n';
  const make = (name: string, tool: string) =>
    `${sdk}export const s = new McpServer({ name: "${name}", version: "1" });\ns.registerTool("${tool}", {}, async () => ({}));\n`;
  const servers = serversOf({
    "package.json": "{}",
    "src/admin.ts": make("admin", "ban_user"),
    "src/public/http.ts": make("public", "list_items"),
    "src/public.ts": make("public", "get_item"),
  });
  assert.deepEqual(
    servers.map((server) => [server.entryPoint, server.name, server.tools.map((t) => t.name)]),
    [
      ["src/admin.ts", "admin", ["ban_user"]],
      ["src/public.ts", "public", ["get_item", "list_items"]],
    ],
  );
});

function summary(servers: ReturnType<typeof serversOf>) {
  return servers.map((server) => [
    server.folder,
    server.framework,
    server.name,
    server.tools.map((tool) => tool.name),
    server.transports,
  ]);
}

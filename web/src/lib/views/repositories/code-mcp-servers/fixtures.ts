import type { TreeFile } from "../code-agents/domain/candidates";
import { sourceDigester } from "./domain/digest";
import { type DetectedServer, findServers } from "./domain/find-servers";

/** Test fixtures: small repositories that provide MCP servers, and some that only use one. */

type Files = Readonly<Record<string, string>>;

const PACKAGE = (name: string) => JSON.stringify({ name });

/** The official TypeScript SDK, v1: a constant name, tools in a second file that imports only the type. */
export const TS_SDK_REPO: Files = {
  "apps/docs/package.json": PACKAGE("@acme/docs-mcp"),
  "apps/docs/Dockerfile": "FROM node:24\n",
  "apps/docs/src/server.ts": `import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SERVER_NAME } from "./names.js";
import { registerSearch } from "./tools/search.js";

export function createServer() {
  const server = new McpServer({ name: SERVER_NAME, version: "1.0.0" });
  // server.registerTool("commented_out", {}, async () => ({ content: [] }));
  server.registerTool(
    "read_page",
    { description: "Read one page.", inputSchema: {} },
    async () => ({ content: [] }),
  );
  registerSearch(server);
  return server;
}
`,
  "apps/docs/src/names.ts": 'export const SERVER_NAME = "acme-docs";\n',
  "apps/docs/src/tools/search.ts": `import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export function registerSearch(server: McpServer) {
  server.tool("search_docs", "Search the docs.", {}, async () => ({ content: [] }));
}
`,
  "apps/docs/src/main.ts": `import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./server.js";

await createServer().connect(new StreamableHTTPServerTransport({}));
`,
  "apps/docs/src/server.test.ts": `import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
new McpServer({ name: "from-a-test", version: "1" });
`,
};

/** A server that registers its tools from a registry its caller passes, as ratel-ai/ratel does. */
export const REGISTRY_REPO: Files = {
  "web/package.json": PACKAGE("platform"),
  "web/Dockerfile": "FROM node:24 AS app\nCOPY web/package.json web/\nENV PORT=3000 API_KEY=x\n",
  "web/src/app/api/mcp/route.ts": `import { createMcp } from "@/mcp/server";
export const POST = () => createMcp({ registry: new Map() });
`,
  "web/src/mcp/server.ts": `import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { productSlug } from "@/platform/name";

export function createMcp(deps: { registry: Map<string, { id: string }> }) {
  const server = new McpServer({ name: productSlug(), version: "0.1.0" });
  server.registerTool("whoami", { description: "Who calls." }, async () => ({ content: [] }));
  for (const operation of deps.registry.values()) {
    server.registerTool(operation.id, {}, async () => ({ content: [] }));
  }
  return server;
}
`,
  "web/src/platform/name.ts": 'export const productSlug = () => "acme".toLowerCase();\n',
  "web/src/mcp/operations/traces.ts": `import { defineOperation } from "../registry";
export const operations = [
  defineOperation({
    id: "list_traces",
    description: "List " + "traces.",
    params: {},
    async execute() { return { rows: [] }; },
  }),
  defineOperation({ id: "get_trace", description: \`One trace.\`, params: {}, execute: async () => null }),
];
// A row with no schema and no handler is no tool.
export const FEATURES = [{ id: "not_a_tool", description: "A feature." }];
`,
};

/** Each other TypeScript framework, one server in its own folder. */
export const TS_FRAMEWORKS_REPO: Files = {
  "v2/package.json": PACKAGE("v2"),
  "v2/index.ts": `import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
serveStdio(() => {
  const server = new McpServer({ name: 'v2-server', version: '1.0.0' });
  server.registerTool('add', { description: 'Add.' }, async () => ({ content: [] }));
  return server;
});
`,
  "low/package.json": PACKAGE("low"),
  "low/index.ts": `import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
const server = new Server({ name: "low-level", version: "1" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: "create_order", description: "Create an order.", inputSchema: { type: "object" } }],
}));
await server.connect(new StdioServerTransport());
`,
  "punkpeye/package.json": PACKAGE("punkpeye"),
  "punkpeye/index.ts": `import { FastMCP } from "fastmcp";
const server = new FastMCP({ name: "Fast One", version: "1.0.0" });
server.addTool({ name: "add", description: "Add two numbers", execute: async () => "2" });
server.start({ transportType: "httpStream", httpStream: { port: 8080 } });
`,
  "prefect/package.json": PACKAGE("prefect"),
  "prefect/index.ts": `import { FastMCP } from '@prefecthq/fastmcp-ts/server'
const server = new FastMCP({ name: 'prefect-one', version: '1.0.0' })
server.tool({ name: 'sum', description: 'Sum' }, ({ a }) => a)
await server.run({ transport: 'http', port: 3000 })
`,
  "mastra/package.json": PACKAGE("mastra"),
  "mastra/index.ts": `import { MCPServer } from "@mastra/mcp";
import { weatherTool, forecast } from "./tools";
export const server = new MCPServer({ id: "m", name: "Mastra One", version: "1", tools: { weatherTool, daily: forecast } });
await server.startStdio();
`,
  "handler/package.json": PACKAGE("handler"),
  "handler/app/api/mcp/route.ts": `import { createMcpHandler } from "mcp-handler";
const handler = createMcpHandler(
  (server) => {
    server.registerTool("roll_dice", { description: "Roll." }, async () => ({ content: [] }));
  },
  { serverInfo: { name: "dice", version: "1.0.0" } },
);
export { handler as GET, handler as POST };
`,
};

/** The Python SDK (v1, v2 and low level) and FastMCP, one server in its own folder. */
export const PYTHON_REPO: Files = {
  "v1/pyproject.toml": '[project]\nname = "orders-mcp"\n',
  "v1/orders/app.py": `from mcp.server.fastmcp import FastMCP

mcp = FastMCP("orders")
`,
  "v1/orders/tools.py": `from .app import mcp


@mcp.tool()
async def refund_order(order_id: str) -> str:
    """Refund an order once."""
    return "ok"


@mcp.tool(name="find-order", description="Find an order.")
def find(order_id: str) -> str:
    return "ok"
`,
  "v1/orders/__main__.py": `from orders import tools
from orders.app import mcp

mcp.run(transport="streamable-http")
`,
  "v2/pyproject.toml": '[project]\nname = "books"\n',
  "v2/server.py": `from mcp.server import MCPServer

mcp = MCPServer("Bookshop")


@mcp.tool()
def search_books(query: str) -> str:
    """Search the catalog."""
    return query


mcp.run(transport="stdio")
`,
  "low/requirements.txt": "mcp\n",
  "low/main.py": `from mcp.server.lowlevel import (
    Server,
)
from mcp.types import Tool

server = Server("low-py")


@server.list_tools()
async def tools():
    return [Tool(name="lookup", description="Look up.", inputSchema={"type": "object"})]
`,
  "fast/requirements.txt": "fastmcp\n",
  "fast/main.py": `from fastmcp import FastMCP

app = FastMCP(name="fast-py")


@app.tool
def greet(name: str) -> str:
    return name


def later(x: int) -> int:
    return x


app.add_tool(later)
`,
};

/** Repositories that only use an MCP server, or that only write about one. */
export const CLIENT_ONLY_REPO: Files = {
  "ts/package.json": PACKAGE("client"),
  "ts/client.ts": `import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const client = new Client({ name: "acme-docs", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL("https://docs.example.com/mcp")));
await client.callTool({ name: "search_docs", arguments: {} });
`,
  "ts/types-only.ts": `import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
export type Register = (server: McpServer) => void;
`,
  "ts/in-process.ts": `import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
export const local = createSdkMcpServer({ name: "in-process", tools: [tool("a", "b", {}, async () => ({}))] });
`,
  "ts/docs.ts": `import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
/* new McpServer({ name: "in-a-comment" }) */
export const SNIPPET = \`const server = new McpServer({ name: "in-a-string" });\`;
export type Kept = McpServer;
`,
  "ts/own-class.ts": `import { Client } from "@modelcontextprotocol/sdk/client/index.js";
class Server { constructor(readonly options: { name: string }) {} }
export const mine = new Server({ name: "http" });
export { Client };
`,
  "py/requirements.txt": "openai-agents\n",
  "py/main.py": `from agents import Agent
from agents.mcp import MCPServerStreamableHttp, MCPServer
from fastmcp import Client
from mcp import ClientSession

docs = MCPServerStreamableHttp(params={"url": "https://docs.example.com/mcp"})
client = Client("https://docs.example.com/mcp")
agent = Agent(name="Support", mcp_servers=[docs])
`,
};

/** The tree entries of a repository's files. */
export function treeOf(files: Files): TreeFile[] {
  return Object.entries(files).map(([path, text]) => ({ path, size: Buffer.byteLength(text) }));
}

/** The servers of a repository's files, as the detection finds them. */
export function serversOf(files: Files): DetectedServer[] {
  const tree = treeOf(files);
  const digester = sourceDigester(tree);
  for (const [path, text] of Object.entries(files)) {
    if (digester.keep(path)) digester.read(path, text);
  }
  return findServers(tree, digester.result());
}

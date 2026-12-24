import type { Language } from "../../code-agents/domain/frameworks";

/**
 * The MCP server frameworks the detection knows. A server is a place that builds one of these
 * classes (or calls the handler), imported from the framework's server module: an import alone, a
 * client class (`Client`, OpenAI's `MCPServerStreamableHttp`) or the in-process server of the Claude
 * Agent SDK (`createSdkMcpServer`) is no server that the repository provides.
 */

export type ServerFramework = "mcp-sdk" | "fastmcp" | "mastra-mcp" | "mcp-handler";

export type ServerRule = {
  id: ServerFramework;
  language: Language;
  /** The module that exports the server: a TypeScript specifier or a Python module. */
  module: RegExp;
  /** What builds a server: a class, or a function for `mcp-handler`. */
  exports: readonly string[];
  /** `new X(…)` in TypeScript; `X(…)` for a Python class or a function. */
  build: "new" | "call";
};

export const SERVER_RULES: readonly ServerRule[] = [
  {
    // v1 is `@modelcontextprotocol/sdk/server/*`; v2 is `@modelcontextprotocol/server`.
    id: "mcp-sdk",
    language: "typescript",
    module: /^@modelcontextprotocol\/(sdk\/server|server|server-legacy)(\/|$)/,
    exports: ["McpServer", "Server"],
    build: "new",
  },
  {
    // `fastmcp` (punkpeye) and `@prefecthq/fastmcp-ts` share the class name and its options.
    id: "fastmcp",
    language: "typescript",
    module: /^(fastmcp|@prefecthq\/fastmcp-ts)(\/server)?$/,
    exports: ["FastMCP"],
    build: "new",
  },
  {
    id: "mastra-mcp",
    language: "typescript",
    module: /^@mastra\/mcp$/,
    exports: ["MCPServer"],
    build: "new",
  },
  {
    // Vercel's handler builds the `McpServer` itself; `@vercel/mcp-adapter` is its old name.
    id: "mcp-handler",
    language: "typescript",
    module: /^(mcp-handler|@vercel\/mcp-adapter)$/,
    exports: ["createMcpHandler", "default"],
    build: "call",
  },
  {
    // v1 names the class `FastMCP`, v2 `MCPServer`; `Server` is the low-level one of both.
    id: "mcp-sdk",
    language: "python",
    module: /^mcp\.server(\.\w+)*$/,
    exports: ["FastMCP", "MCPServer", "Server"],
    build: "call",
  },
  {
    id: "fastmcp",
    language: "python",
    module: /^fastmcp(\.server(\.\w+)*)?$/,
    exports: ["FastMCP"],
    build: "call",
  },
];

/** Whether a module is an MCP server module of the language: a file that imports it can hold tools. */
export function isServerModule(language: Language, module: string): boolean {
  return SERVER_RULES.some((rule) => rule.language === language && rule.module.test(module));
}

export type Transport = "stdio" | "http" | "sse";

/** The code that shows a transport: a transport class, a start call or the option of one. */
const TRANSPORT_CODE: readonly (readonly [Transport, RegExp])[] = [
  [
    "stdio",
    /\b(StdioServerTransport|serveStdio|startStdio|stdio_server|run_stdio_async|run_stdio)\b/,
  ],
  [
    "http",
    /\b(\w*StreamableHTTPServerTransport|StreamableHTTPSessionManager|StreamableHTTPTransport|streamable_http_app|http_app|startHTTP|run_streamable_http_async|run_http_async|createMcpHandler)\b/,
  ],
  ["sse", /\b(SSEServerTransport|SseServerTransport|startSSE|sse_app|run_sse_async)\b/],
];

/** The values of a `transport`/`transportType` option. */
const TRANSPORT_VALUES: Readonly<Record<string, Transport>> = {
  stdio: "stdio",
  http: "http",
  httpStream: "http",
  "streamable-http": "http",
  sse: "sse",
};

/** The transports some code names, from its skeleton and the values of its transport options. */
export function transportsOf(skeleton: string, options: readonly string[]): Transport[] {
  const found = new Set<Transport>();
  for (const [transport, code] of TRANSPORT_CODE) if (code.test(skeleton)) found.add(transport);
  for (const option of options) {
    const transport = TRANSPORT_VALUES[option];
    if (transport) found.add(transport);
  }
  return [...found];
}

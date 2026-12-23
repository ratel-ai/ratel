import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolResultSchema,
  ListToolsResultSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { redactJson, shellQuote } from "../../sandboxes/container-run";
import { redact } from "../../sandboxes/domain/contract";
import type { VmSession } from "../../sandboxes/vm-session";
import type { RunningServer } from "./server-container";

/**
 * The MCP client of an eval: the client of the MCP SDK, whose HTTP requests run as `curl` in the
 * VM. All that comes back is from the code of a customer, so it is data: its size has a limit, a
 * secret of the profile is replaced in it, and nothing in it is run. The SDK's own `callTool` and
 * `listTools` compile the output schemas of the server, and a regular expression in a schema could
 * hold the worker for all projects. So the client sends plain requests.
 */
export type ServerTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** The server says `readOnlyHint: true`. */
  readOnly: boolean;
};

export type ToolAnswer = {
  isError: boolean;
  /** The text parts of the result, one after the other. */
  text: string;
  structured: unknown;
  /** The error of the protocol when the call gave no result. */
  error: string | null;
};

export type ServerClient = {
  tools(): Promise<ServerTool[]>;
  call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolAnswer>;
  close(): Promise<void>;
};

const CONNECT_MS = 60_000;
export const CALL_TIMEOUT_MS = 60_000;
const MAX_TOOLS = 500;
const MAX_PAGES = 20;
const MAX_DESCRIPTION_CHARS = 8_000;
/** The envelope of an answer of 1 MiB, with room for its escapes. */
const MAX_ENVELOPE_BYTES = 4 * 1024 * 1024;
const SLACK_S = 10;
/** The visible characters that the MCP specification permits in a session id. */
const SESSION_ID = /^[\x21-\x7e]{1,1024}$/;

const envelopeSchema = z.object({
  status: z.number().int().min(100).max(599),
  session: z.string().optional(),
  message: z.unknown().optional(),
  text: z.string().optional(),
  tooLarge: z.boolean().optional(),
});

export async function connectServer(
  vm: VmSession,
  server: RunningServer,
  hidden: readonly string[],
): Promise<ServerClient> {
  const client = new Client({ name: "ratel-evals", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://server.invalid/mcp"), {
    fetch: vmFetch(vm, server.port),
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1_000,
      maxReconnectionDelay: 1_000,
      reconnectionDelayGrowFactor: 1,
    },
  });
  await client.connect(transport, { timeout: CONNECT_MS });
  return {
    async tools() {
      const found: ServerTool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES && found.length < MAX_TOOLS; page++) {
        const answer = await client.request(
          { method: "tools/list", params: cursor === undefined ? {} : { cursor } },
          ListToolsResultSchema,
          { timeout: CONNECT_MS },
        );
        for (const { name, description, inputSchema, annotations } of answer.tools) {
          found.push({
            name,
            description: redact(description ?? "", hidden).slice(0, MAX_DESCRIPTION_CHARS),
            inputSchema: redactJson(inputSchema, hidden) as Record<string, unknown>,
            readOnly: annotations?.readOnlyHint === true,
          });
        }
        cursor = answer.nextCursor;
        if (cursor === undefined) break;
      }
      return found.slice(0, MAX_TOOLS);
    },
    async call(name, args, signal) {
      try {
        const answer = await client.request(
          { method: "tools/call", params: { name, arguments: args } },
          CallToolResultSchema,
          { timeout: CALL_TIMEOUT_MS, ...(signal ? { signal } : {}) },
        );
        const text = answer.content
          .map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
          .join("\n");
        return {
          isError: answer.isError === true,
          text: redact(text, hidden),
          structured: redactJson(answer.structuredContent ?? null, hidden),
          error: null,
        };
      } catch (error) {
        if (signal?.aborted) throw error;
        // An error of the server is a result of the call. Another one is a failure of the run.
        if (!(error instanceof McpError)) throw error;
        return { isError: true, text: "", structured: null, error: redact(error.message, hidden) };
      }
    },
    close: () => client.close(),
  };
}

/** `fetch` for the transport: one POST is one `curl` in the VM. It reaches only the gateway. */
export function vmFetch(vm: Pick<VmSession, "exec">, port: number): FetchLike {
  return async (_url, init) => {
    // The client opens a stream for messages of the server, and ends its session. Neither is needed.
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const headers = new Headers(init.headers);
    const sent = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version"].flatMap(
      (name) => {
        const value = headers.get(name);
        return value === null ? [] : [`-H ${shellQuote(`${name}: ${value}`)}`];
      },
    );
    const timeoutS = Math.ceil(CALL_TIMEOUT_MS / 1000) + SLACK_S;
    const body = String(init.body ?? "");
    const ran = await vm.exec({
      command: `curl -sS --max-time ${timeoutS} -X POST -H 'Expect:' ${sent.join(" ")} --data-binary @- http://127.0.0.1:${port}/mcp | head -c ${MAX_ENVELOPE_BYTES}`,
      timeoutS: timeoutS + SLACK_S,
      stdin: body,
    });
    init.signal?.throwIfAborted();
    const envelope = envelopeSchema.safeParse(parsed(ran.stdout));
    if (!envelope.success) throw new Error("the gateway of the server gave no answer");
    return responseOf(envelope.data, idOf(body));
  };
}

function responseOf(
  { status, session, message, text, tooLarge }: z.output<typeof envelopeSchema>,
  id: unknown,
): Response {
  const headers = new Headers({ "content-type": "application/json" });
  if (session !== undefined && SESSION_ID.test(session)) headers.set("mcp-session-id", session);
  if (tooLarge) {
    const error = { code: -32000, message: "The server answered more than 1 MiB." };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, error }), { status: 200, headers });
  }
  if (status === 202 || status === 204) return new Response(null, { status });
  if (message !== undefined) return new Response(JSON.stringify(message), { status, headers });
  return new Response(text ?? "The server gave no JSON-RPC answer.", {
    status: status < 400 ? 502 : status,
  });
}

function idOf(body: string): unknown {
  const message = parsed(body);
  return typeof message === "object" && message !== null && "id" in message ? message.id : null;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

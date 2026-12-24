import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { storable } from "@/lib/platform/storable";
import { shellQuote } from "../../sandboxes/container-run";
import type { VmSession } from "../../sandboxes/vm-session";
import type { Redaction } from "./redaction";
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
  tools(signal?: AbortSignal): Promise<ServerTool[]>;
  call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolAnswer>;
  close(): Promise<void>;
};

/**
 * The server gave no usable answer: a wrong path, a refused login, a crash. The message is for the
 * developer, and redacted. It has no cause: the error of the SDK holds the body of the answer.
 */
export class ServerFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerFailure";
  }
}

/** The gateway is a program of Ratel: with no answer from it, the run says nothing of the server. */
class GatewayFailure extends Error {}

const CONNECT_MS = 60_000;
export const CALL_TIMEOUT_MS = 60_000;
const MAX_TOOLS = 500;
const MAX_PAGES = 20;
const MAX_DESCRIPTION_CHARS = 8_000;
const MAX_TOOLS_CHARS = 1024 * 1024;
const MAX_ERROR_CHARS = 2_000;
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
  redaction: Redaction,
): Promise<ServerClient> {
  const clean = redaction.text;
  let vmError: unknown;
  const fetchInVm = vmFetch(
    {
      exec: (input) =>
        vm.exec(input).catch((error: unknown) => {
          vmError = error;
          throw error;
        }),
    },
    server.port,
  );
  /** A failure of the VM goes on as it is. Any other one is of the server. */
  const messageOf = (error: unknown, signal?: AbortSignal): string => {
    if (vmError !== undefined) throw vmError;
    if (error instanceof GatewayFailure) throw error;
    signal?.throwIfAborted();
    const message = error instanceof Error ? error.message : "The server did not answer.";
    return storable(clean(message).slice(0, MAX_ERROR_CHARS));
  };
  const client = new Client({ name: "ratel-evals", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://server.invalid/mcp"), {
    fetch: fetchInVm,
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1_000,
      maxReconnectionDelay: 1_000,
      reconnectionDelayGrowFactor: 1,
    },
  });
  try {
    await client.connect(transport, { timeout: CONNECT_MS });
  } catch (error) {
    throw new ServerFailure(`The server did not accept the connection. ${messageOf(error)}`);
  }
  return {
    async tools(signal) {
      const found = new Map<string, ServerTool>();
      let chars = 0;
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES && found.size < MAX_TOOLS; page++) {
        const answer = await client
          .request(
            { method: "tools/list", params: cursor === undefined ? {} : { cursor } },
            ListToolsResultSchema,
            { timeout: CONNECT_MS, ...(signal ? { signal } : {}) },
          )
          .catch((error: unknown) => {
            throw new ServerFailure(
              `The server did not list its tools. ${messageOf(error, signal)}`,
            );
          });
        for (const { name, description, inputSchema, annotations } of answer.tools) {
          const tool = {
            name: clean(name),
            description: storable(clean(description ?? "").slice(0, MAX_DESCRIPTION_CHARS)),
            inputSchema: redaction.deep(inputSchema) as Record<string, unknown>,
            readOnly: annotations?.readOnlyHint === true,
          };
          chars += JSON.stringify(tool).length;
          if (chars > MAX_TOOLS_CHARS) {
            throw new ServerFailure("The tools of the server have more than 1 MiB of text.");
          }
          // One name is one tool: it is read-only when each entry with the name says so.
          const same = found.get(tool.name);
          found.set(tool.name, same ? { ...same, readOnly: same.readOnly && tool.readOnly } : tool);
        }
        cursor = answer.nextCursor;
        if (cursor === undefined) break;
      }
      return [...found.values()].slice(0, MAX_TOOLS);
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
          text: clean(text),
          structured: redaction.deep(answer.structuredContent ?? null),
          error: null,
        };
      } catch (error) {
        // An error of the server is a result of the call, also one of HTTP.
        return { isError: true, text: "", structured: null, error: messageOf(error, signal) };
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
    if (ran.stdout === "") throw new GatewayFailure("the gateway of the server gave no answer");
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

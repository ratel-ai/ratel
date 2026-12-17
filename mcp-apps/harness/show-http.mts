/**
 * PROTOTYPE (show): the stage demo server (show-demo.ts with the stage, fake data only, no database
 * and no Ratel API key) over Streamable HTTP, to add as a claude.ai custom connector through a tunnel.
 *
 *   cd mcp-apps && RATEL_STAGE_SECRET=$(openssl rand -hex 16) PORT=4196 \
 *     LOG_LEVEL=silent npx tsx harness/show-http.mts
 *   ngrok http 4196
 *
 * MCP answers only at /mcp/<RATEL_STAGE_SECRET>; any other path is 404, because a tunnel makes
 * the port public. The server never prints the secret. It listens on 127.0.0.1 only.
 * Each MCP session has its own server; all of them share one stage store, so a card that
 * show opens in one session can be read by a view's stage_get in another.
 * Every message in and out is one line of RATEL_STAGE_LOG (stage-log.ts), tagged with the session.
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { StageStore } from "@/lib/mcp/show/stage";
import { createShowDemoServer } from "./show-demo";
import { logStageTransport, openStageLog } from "./stage-log";

const secret = process.env.RATEL_STAGE_SECRET ?? "";
if (!/^[0-9a-f]{32,}$/.test(secret)) {
  process.stderr.write("RATEL_STAGE_SECRET must be at least 32 lowercase hex characters\n");
  process.exit(1);
}
const port = Number(process.env.PORT ?? 4196);
const mcpPath = `/mcp/${secret}`;
const MAX_SESSIONS = 100;
const MAX_BODY = 1_000_000;

const log = openStageLog();
const stages = new StageStore();
const sessions = new Map<string, StreamableHTTPServerTransport>();

function answer(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, message: string) {
  answer(res, status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null });
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function openSession(): Promise<StreamableHTTPServerTransport> {
  if (sessions.size >= MAX_SESSIONS) {
    // The oldest session goes first; a Map keeps insertion order.
    const [oldest] = sessions.keys();
    await sessions.get(oldest)?.close();
    sessions.delete(oldest);
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id) => {
      sessions.set(id, transport);
      log(`[${id.slice(0, 8)}] session opened`);
    },
  });
  transport.onclose = () => {
    if (transport.sessionId) sessions.delete(transport.sessionId);
  };
  const server = await createShowDemoServer({ stage: true, stages });
  await server.connect(transport);
  // The tag is the session id once the transport has one.
  logStageTransport(transport, log, () => transport.sessionId?.slice(0, 8) ?? "new");
  return transport;
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname !== mcpPath) {
    res.writeHead(404).end();
    return;
  }
  const sessionId = req.headers["mcp-session-id"];
  const existing = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;

  if (req.method === "POST") {
    let body: unknown;
    try {
      body = await readJson(req);
    } catch {
      rpcError(res, 400, "Parse error");
      return;
    }
    if (existing) {
      await existing.handleRequest(req, res, body);
      return;
    }
    if (sessionId === undefined && isInitializeRequest(body)) {
      const transport = await openSession();
      await transport.handleRequest(req, res, body);
      return;
    }
    if (sessionId === undefined) {
      rpcError(res, 400, "No session");
      return;
    }
    // A session this process does not know (it restarted): a host's view keeps its old id and never
    // opens a new session, so the call is served without one. Stages live in the shared store.
    log(`[${String(sessionId).slice(0, 8)}] unknown session, served without one`);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = await createShowDemoServer({ stage: true, stages });
    await server.connect(transport);
    logStageTransport(transport, log, () => `${String(sessionId).slice(0, 8)}*`);
    res.on("close", () => void server.close());
    await transport.handleRequest(req, res, body);
    return;
  }
  if (req.method === "DELETE" && !existing) {
    res.writeHead(200).end();
    return;
  }
  if (req.method === "GET" || req.method === "DELETE") {
    if (!existing) {
      rpcError(res, sessionId === undefined ? 400 : 404, sessionId === undefined ? "No session" : "Session not found");
      return;
    }
    await existing.handleRequest(req, res);
    return;
  }
  res.writeHead(405, { allow: "GET, POST, DELETE" }).end();
}

const http = createServer((req, res) => {
  handle(req, res).catch(() => {
    if (!res.headersSent) rpcError(res, 500, "Internal error");
    else res.end();
  });
});
http.listen(port, "127.0.0.1", () => {
  log(`start http port ${port} cwd ${process.cwd()}`);
  process.stderr.write(`ratel stage demo server on http://127.0.0.1:${port} (MCP under a secret path)\n`);
});

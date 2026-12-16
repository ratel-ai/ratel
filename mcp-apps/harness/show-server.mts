/**
 * PROTOTYPE (show): a stdio MCP server for trying `show` in Claude without a database
 * (show-demo.ts). `--stage` adds the live cards' stages (stage_set, stage_get).
 *
 *   cd mcp-apps && LOG_LEVEL=silent npx tsx harness/show-server.mts [--stage]
 *
 * With `--stage`, every message in and out is one line of RATEL_STAGE_LOG
 * (default /tmp/claude-501/s/ratel-stage-demo.log): which client, which tool, which stage and
 * version, and each error. It shows whether a view's stage_get reaches the server at all.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { createShowDemoServer } from "./show-demo";

const stage = process.argv.includes("--stage");
const server = await createShowDemoServer({ stage });
const transport = new StdioServerTransport();
await server.connect(transport);
process.stderr.write(`ratel show demo server on stdio${stage ? ", with the stage" : ""}\n`);

if (stage) {
  const file = process.env.RATEL_STAGE_LOG ?? "/tmp/claude-501/s/ratel-stage-demo.log";
  mkdirSync(path.dirname(file), { recursive: true });
  const log = (line: string) => {
    try {
      appendFileSync(file, `${new Date().toISOString()} pid ${process.pid} ${line}\n`);
    } catch {
      // A log that cannot be written never breaks the server.
    }
  };
  const short = (value: unknown) => JSON.stringify(value)?.slice(0, 300);
  const calls = new Map<string | number, string>();
  log(`start ${process.argv.slice(2).join(" ")} cwd ${process.cwd()}`);

  const received = transport.onmessage;
  transport.onmessage = (message: JSONRPCMessage) => {
    const m = message as { id?: string | number; method?: string; params?: Record<string, unknown> };
    if (m.method === "initialize") {
      const params = m.params as { clientInfo?: unknown; capabilities?: Record<string, unknown> } | undefined;
      log(`in initialize client ${short(params?.clientInfo)} capabilities ${short(params?.capabilities)}`);
    } else if (m.method === "tools/call") {
      const name = String(m.params?.name ?? "");
      const args = (m.params?.arguments ?? {}) as Record<string, unknown>;
      if (m.id !== undefined) calls.set(m.id, name);
      const blocks = Array.isArray(args.blocks) ? (args.blocks as { kind?: string }[]).map((b) => b.kind).join(",") : "";
      log(
        `in tools/call ${name} id ${m.id}${args.stageId ? ` stage ${args.stageId}` : ""}${args.since !== undefined ? ` since ${args.since}` : ""}${args.view ? ` view "${args.view}"` : ""}${args.stage ? " stage:true" : ""}${blocks ? ` blocks ${blocks}` : ""}`,
      );
    } else if (m.method) {
      log(`in ${m.method}${m.id !== undefined ? ` id ${m.id}` : ""}`);
    }
    received?.(message);
  };

  const send = transport.send.bind(transport);
  transport.send = async (message: JSONRPCMessage) => {
    const m = message as { id?: string | number; result?: Record<string, unknown>; error?: { code: number; message: string } };
    const name = m.id !== undefined ? calls.get(m.id) : undefined;
    if (name !== undefined && m.id !== undefined) {
      calls.delete(m.id);
      const result = m.result as { isError?: boolean; structuredContent?: { data?: Record<string, unknown>; message?: string }; _meta?: Record<string, unknown> } | undefined;
      const data = result?.structuredContent?.data;
      const view = result?._meta?.["sh.ratel/view"] as { stage?: { id: string; version: number } } | undefined;
      const facts = [
        data?.stageId ? `stage ${data.stageId}` : view?.stage ? `stage ${view.stage.id}` : "",
        data?.version !== undefined ? `v${data.version}` : view?.stage ? `v${view.stage.version}` : "",
        data?.changed !== undefined ? `changed ${data.changed}` : "",
        data?.watched !== undefined ? `watched ${data.watched}` : "",
      ].filter(Boolean);
      if (m.error) log(`out ${name} id ${m.id} JSON-RPC error ${m.error.code} ${m.error.message}`);
      else if (result?.isError) log(`out ${name} id ${m.id} isError ${short(result.structuredContent?.message ?? result)}`);
      else log(`out ${name} id ${m.id} ok ${facts.join(" ")}`);
    } else if (m.error) {
      log(`out id ${m.id} JSON-RPC error ${m.error.code} ${m.error.message}`);
    }
    return send(message);
  };
  transport.onclose = ((closed) => () => {
    log("close");
    closed?.();
  })(transport.onclose);
}

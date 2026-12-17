/**
 * PROTOTYPE (show): one line of RATEL_STAGE_LOG (default /tmp/claude-501/s/ratel-stage-demo.log)
 * per message in and out of a stage demo server: which client, which tool, which stage and version,
 * and each error. It shows whether a view's stage_get reaches the server at all.
 * Used by show-server.mts (stdio) and show-http.mts (Streamable HTTP).
 */
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

export type StageLog = (line: string) => void;

export function openStageLog(): StageLog {
  const file = process.env.RATEL_STAGE_LOG ?? "/tmp/claude-501/s/ratel-stage-demo.log";
  mkdirSync(path.dirname(file), { recursive: true });
  return (line) => {
    try {
      appendFileSync(file, `${new Date().toISOString()} pid ${process.pid} ${line}\n`);
    } catch {
      // A log that cannot be written never breaks the server.
    }
  };
}

const short = (value: unknown) => JSON.stringify(value)?.slice(0, 300);
/** The last display mode each stage's view reported, across sessions, to log each change once. */
const shownAs = new Map<string, string>();

/** Wraps a connected transport so each message in and out is logged; `tag` names the session. */
export function logStageTransport(
  transport: Transport,
  log: StageLog,
  tag: () => string = () => "",
): void {
  const tagged: StageLog = (line) => {
    const name = tag();
    log(name ? `[${name}] ${line}` : line);
  };
  const calls = new Map<string | number, string>();

  const received = transport.onmessage;
  transport.onmessage = (message, extra) => {
    const m = message as {
      id?: string | number;
      method?: string;
      params?: Record<string, unknown>;
    };
    if (m.method === "initialize") {
      const params = m.params as
        | { clientInfo?: unknown; capabilities?: Record<string, unknown> }
        | undefined;
      tagged(
        `in initialize client ${short(params?.clientInfo)} capabilities ${short(params?.capabilities)}`,
      );
    } else if (m.method === "tools/call") {
      const name = String(m.params?.name ?? "");
      const args = (m.params?.arguments ?? {}) as Record<string, unknown>;
      if (m.id !== undefined) calls.set(m.id, name);
      if (
        name === "stage_get" &&
        typeof args.stageId === "string" &&
        typeof args.shownAs === "string"
      ) {
        const before = shownAs.get(args.stageId);
        if (before !== args.shownAs) {
          shownAs.set(args.stageId, args.shownAs);
          tagged(`mode ${args.stageId} ${before ?? "none"} -> ${args.shownAs}`);
        }
      }
      const blocks = Array.isArray(args.blocks)
        ? (args.blocks as { kind?: string }[]).map((b) => b.kind).join(",")
        : "";
      tagged(
        `in tools/call ${name} id ${m.id}${args.stageId ? ` stage ${args.stageId}` : ""}${args.since !== undefined ? ` since ${args.since}` : ""}${args.shownAs ? ` shownAs ${args.shownAs}` : ""}${args.inView !== undefined ? ` inView ${args.inView}` : ""}${args.viewId ? ` viewId ${String(args.viewId).slice(0, 4)}` : ""}${args.view ? ` view "${args.view}"` : ""}${args.stage ? " stage:true" : ""}${blocks ? ` blocks ${blocks}` : ""}`,
      );
    } else if (m.method) {
      tagged(`in ${m.method}${m.id !== undefined ? ` id ${m.id}` : ""}`);
    }
    received?.(message, extra);
  };

  const send = transport.send.bind(transport);
  transport.send = async (message: JSONRPCMessage, options) => {
    const m = message as {
      id?: string | number;
      result?: Record<string, unknown>;
      error?: { code: number; message: string };
    };
    const name = m.id !== undefined ? calls.get(m.id) : undefined;
    if (name !== undefined && m.id !== undefined) {
      calls.delete(m.id);
      const result = m.result as
        | {
            isError?: boolean;
            structuredContent?: { data?: Record<string, unknown>; message?: string };
            _meta?: Record<string, unknown>;
          }
        | undefined;
      const data = result?.structuredContent?.data;
      const view = result?._meta?.["sh.ratel/view"] as
        | { stage?: { id: string; version: number } }
        | undefined;
      const facts = [
        data?.stageId ? `stage ${data.stageId}` : view?.stage ? `stage ${view.stage.id}` : "",
        data?.version !== undefined
          ? `v${data.version}`
          : view?.stage
            ? `v${view.stage.version}`
            : "",
        data?.changed !== undefined ? `changed ${data.changed}` : "",
        data?.watched !== undefined ? `watched ${data.watched}` : "",
        data?.applied !== undefined
          ? `applied ${data.applied} reason ${data.reason} views ${data.views}`
          : "",
        name === "stage_set" && data ? `shownAs ${data.shownAs ?? "none"}` : "",
        name === "stage_set" && data ? `lastSeenAgoMs ${data.lastSeenAgoMs ?? "none"}` : "",
      ].filter(Boolean);
      if (m.error)
        tagged(`out ${name} id ${m.id} JSON-RPC error ${m.error.code} ${m.error.message}`);
      else if (result?.isError)
        tagged(
          `out ${name} id ${m.id} isError ${short(result.structuredContent?.message ?? result)}`,
        );
      else tagged(`out ${name} id ${m.id} ok ${facts.join(" ")}`);
    } else if (m.error) {
      tagged(`out id ${m.id} JSON-RPC error ${m.error.code} ${m.error.message}`);
    }
    return send(message, options);
  };

  transport.onclose = ((closed) => () => {
    tagged(`close`);
    closed?.();
  })(transport.onclose);
}

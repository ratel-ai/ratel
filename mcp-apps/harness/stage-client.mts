/**
 * PROTOTYPE (stage): drives the stdio demo server with `--stage` as a host and a model would, and
 * prints what each step answers: show opens a stage, the view polls stage_get, stage_set changes it.
 *
 *   cd mcp-apps && npx tsx harness/stage-client.mts
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(ROOT, "node_modules/tsx/dist/cli.mjs"), path.join(ROOT, "harness/show-server.mts"), "--stage"],
  env: { LOG_LEVEL: "silent", TSX_TSCONFIG_PATH: path.join(ROOT, "tsconfig.json"), PATH: process.env.PATH ?? "", ...(process.env.RATEL_STAGE_LOG ? { RATEL_STAGE_LOG: process.env.RATEL_STAGE_LOG } : {}) },
  stderr: "inherit",
});
const client = new Client({ name: "stage-client", version: "0.0.0" });
await client.connect(transport);

type Result = { content?: { type: string; text?: string }[]; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown>; isError?: boolean };
const text = (result: Result) => result.content?.map((part) => part.text).join("\n") ?? "";
const view = (result: Result) => result._meta?.["sh.ratel/view"] as { stage?: { id: string; version: number }; blocks?: { kind: string }[]; openStage?: boolean } | undefined;
const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Result;
const step = (title: string) => console.log(`\n=== ${title}`);

const tools = (await client.listTools()).tools;
step("tools");
for (const tool of tools) console.log(`${tool.name}  _meta.ui=${JSON.stringify((tool._meta as { ui?: unknown } | undefined)?.ui ?? null)}`);

const cost = { version: 1, kind: "metric", measures: [{ measure: "cost", aggregation: "sum" }] };
const errors = { version: 1, kind: "metric", measures: [{ measure: "error_rate", aggregation: "avg" }] };

step("show, stage:true");
const opened = await call("show", { stage: true, title: "Cost this week", blocks: [{ kind: "number", query: cost, compare: "previous" }, { kind: "chart", query: cost, chart: "line" }] });
console.log(text(opened));
const stageId = view(opened)?.stage?.id ?? "";
console.log("view:", JSON.stringify({ stage: view(opened)?.stage, openStage: view(opened)?.openStage, blocks: view(opened)?.blocks?.map((b) => b.kind) }));

step("stage_set before the view read it");
console.log(text(await call("stage_set", { stageId, title: "Errors", blocks: [{ kind: "chart", query: errors, chart: "line" }] })));

step("stage_get as the view, since 0, then since the version it got");
const first = await call("stage_get", { stageId, since: 0 });
console.log(text(first), JSON.stringify(view(first)?.stage));
console.log(text(await call("stage_get", { stageId, since: view(first)?.stage?.version ?? 0 })));

step("stage_set while the view reads it");
const set = await call("stage_set", { stageId, title: "Failing tools", blocks: [{ kind: "table", query: { kind: "sql", text: "select tool, failed_runs, error_rate from tools" } }, { kind: "health" }] });
console.log(text(set));
console.log("has a view binding in _meta:", set._meta !== undefined);
const next = await call("stage_get", { stageId, since: 2 });
console.log(text(next), JSON.stringify(view(next)?.blocks?.map((b) => b.kind)));

step("errors");
console.log(text(await call("stage_set", { stageId: "s_nope", blocks: [{ kind: "health" }] })));
console.log(text(await call("show", { title: "plain card", blocks: [{ kind: "health" }] })).split("\n")[0]);

await client.close();

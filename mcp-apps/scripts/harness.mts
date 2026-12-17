/**
 * The MCP Apps dev harness: any view, with any of its fixtures, in light and
 * dark side by side, hosted by ext-apps' AppBridge. No server, no MCP host.
 *
 *   pnpm --filter @ratel/mcp-apps dev   http://localhost:4180
 *   PORT=4200 pnpm --filter @ratel/mcp-apps dev
 *
 * PROTOTYPE (stage): /stage hosts the show view against the real demo server with the stage
 * (harness/show-demo.ts) in this process: a scripted agent asks, the side panel morphs.
 *
 * Each page load rebuilds the view, so editing a view or a DS component and
 * reloading shows the change. Fixtures are views/<view>/fixtures.ts.
 */
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import type { ViewFixtures } from "../shell/types";
import type { HarnessConfig } from "../harness/host";
import { buildView } from "./build.mjs";
import { COMBOS } from "../harness/combos";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 4180);

async function hostScript(entry = "host.ts"): Promise<string> {
  const result = await build({
    entryPoints: [path.join(ROOT, "harness", entry)],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2020",
    logLevel: "silent",
  });
  return result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
}

async function fixturesFor(view: string): Promise<ViewFixtures> {
  const file = path.join(ROOT, "views", view, "fixtures.ts");
  if (!existsSync(file)) return {};
  const imported = (await import(`${pathToFileURL(file).href}?t=${Date.now()}`)) as { default: ViewFixtures | { default: ViewFixtures } };
  const value = imported.default as ViewFixtures & { default?: ViewFixtures };
  return value.default ?? value;
}

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const PAGE_STYLE = `
  body { margin: 0; font: 13px/1.4 ui-sans-serif, system-ui, sans-serif; background: #e9ecea; color: #111; }
  nav { padding: 10px 16px; background: #111614; color: #eef1ef; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
  nav a { color: #eef1ef; } nav a.on { color: #ed5126; font-weight: 600; }
  #frames { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 16px; padding: 16px; }
  .frame { border-radius: 10px; overflow: hidden; border: 1px solid #c9cfcc; }
  .frame header { padding: 6px 10px; font-weight: 600; text-transform: uppercase; font-size: 11px; letter-spacing: .04em; }
  .frame-dark { background: #1b1f1d; } .frame-dark header { color: #a9acaa; }
  .frame-light { background: #f4f5f4; } .frame-light header { color: #4b514e; }
  .frame-fullscreen { grid-column: 1 / -1; }
  .slot { padding: 12px; } iframe { width: 100%; border: 0; height: 320px; display: block; border-radius: 8px; }
  ol[data-log] { margin: 0; padding: 6px 10px 10px 28px; font: 11px ui-monospace, monospace; color: #888; max-height: 120px; overflow: auto; }
`;

async function viewPage(view: string, fixtureName: string | null, themes: Array<"light" | "dark">): Promise<string> {
  const [built, fixtures, script] = await Promise.all([buildView(view), fixturesFor(view), hostScript()]);
  const names = Object.keys(fixtures);
  const chosen = fixtureName && fixtures[fixtureName] ? fixtureName : names[0];
  const fixture = chosen ? fixtures[chosen] : { tool: view };
  const config: HarnessConfig = { view, html: built.html, frames: themes.map((theme) => ({ theme, fixture })) };
  const kb = (Buffer.byteLength(built.html) / 1024).toFixed(0);
  const links = names
    .map((name) => `<a class="${name === chosen ? "on" : ""}" href="/view/${view}?fixture=${encodeURIComponent(name)}">${escape(name)}</a>`)
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(view)} · MCP Apps harness</title><style>${PAGE_STYLE}</style></head>
<body><nav><a href="/">views</a><strong>${escape(view)}</strong><span>${kb} KB</span>${links}</nav>
<div id="frames"></div>
<script type="application/json" id="harness-config">${JSON.stringify(config).replace(/</g, "\\u003c")}</script>
<script>${script}</script></body></html>`;
}

const CHAT_STYLE = `
  body { background: #262624; color: #e8e6dc; font: 15px/1.6 ui-sans-serif, system-ui, sans-serif; }
  body.light { background: #faf9f5; color: #141413; }
  #frames { display: block; max-width: 720px; margin: 0 auto; padding: 24px 16px 80px; }
  p.user { margin: 24px 0 16px auto; max-width: 80%; width: fit-content; background: #141413; padding: 8px 14px; border-radius: 14px; }
  body.light p.user { background: #f0eee6; }
  p.say { margin: 12px 0; }
  .frame { border: 1px solid #3d3d3a; border-radius: 10px; overflow: hidden; margin: 8px 0; background: transparent; }
  body.light .frame { border-color: #dedcd1; }
  .frame .slot { padding: 0; } .frame iframe { height: 60px; border-radius: 0; }
  .frame .measure { font: 11px ui-monospace, monospace; color: #888; padding: 2px 8px; text-align: right; border-top: 1px dashed #555; }
  .frame-fullscreen { position: fixed; inset: 0; z-index: 10; margin: 0; border-radius: 0; background: #262624; }
  .frame-fullscreen iframe { height: 100vh !important; }
`;

async function comboPage(name: string, theme: "light" | "dark", maxHeight: number | undefined, measure: boolean, width = 720): Promise<string | null> {
  const combo = COMBOS[name];
  if (!combo) return null;
  const [built, fixtures, script] = await Promise.all([buildView("show"), fixturesFor("show"), hostScript()]);
  const config: HarnessConfig = {
    view: "show",
    html: built.html,
    chat: true,
    ...(maxHeight ? { maxHeight } : {}),
    after: combo.after,
    frames: combo.steps.map((step) => ({ theme, fixture: fixtures[step.fixture], before: step.before, user: step.user })),
  };
  const kb = (Buffer.byteLength(built.html) / 1024).toFixed(0);
  const links = Object.entries(COMBOS)
    .map(([key, entry]) => `<a class="${key === name ? "on" : ""}" href="/combo/${key}?theme=${theme}">${escape(entry.title)}</a>`)
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(combo.title)} · show</title><style>${PAGE_STYLE}${CHAT_STYLE}#frames{max-width:${width}px}${measure ? "" : ".frame .measure{display:none}"}</style></head>
<body class="${theme}"><nav><a href="/">views</a><strong>show</strong><span>${kb} KB</span>${links}</nav>
<div id="frames"></div>
<script type="application/json" id="harness-config">${JSON.stringify(config).replace(/</g, "\\u003c")}</script>
<script>${script}</script></body></html>`;
}

// PROTOTYPE (stage): the demo server with the stage, in this process, and a client of it for the page's host.
let stageClient: Promise<Client> | null = null;
function stageServer(): Promise<Client> {
  stageClient ??= (async () => {
    const { createShowDemoServer } = await import("../harness/show-demo");
    const server = await createShowDemoServer({ stage: true });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "ratel-stage-harness", version: "0.1.0" });
    await client.connect(clientSide);
    return client;
  })();
  return stageClient;
}

async function readJson(request: import("node:http").IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
}

const STAGE_STYLE = `
  body { margin: 0; height: 100vh; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr); grid-template-rows: auto minmax(0, 1fr); background: #262624; color: #e8e6dc; font: 15px/1.6 ui-sans-serif, system-ui, sans-serif; }
  body.light { background: #faf9f5; color: #141413; }
  nav { grid-column: 1 / -1; }
  #left { display: grid; grid-template-rows: minmax(0, 1fr) auto; min-height: 0; border-right: 1px solid #3d3d3a; }
  #chat { overflow: auto; padding: 16px 20px 40px; }
  #controls { padding: 10px 16px; border-top: 1px solid #3d3d3a; display: grid; gap: 8px; font-size: 12px; }
  #controls button { font: inherit; font-size: 13px; padding: 8px 12px; border-radius: 8px; border: 0; background: #ed5126; color: white; cursor: pointer; text-align: left; }
  #controls button:disabled { background: #555; cursor: default; }
  #context { white-space: pre-wrap; font: 11px ui-monospace, monospace; color: #c9c7bd; background: #1b1b19; padding: 6px 8px; border-radius: 6px; min-height: 2em; }
  body.light #context { background: #f0eee6; color: #333; }
  #log { margin: 0; padding: 0 0 0 16px; max-height: 90px; overflow: auto; font: 10.5px ui-monospace, monospace; color: #888; }
  p.user { margin: 20px 0 10px auto; max-width: 80%; width: fit-content; background: #141413; padding: 8px 14px; border-radius: 14px; }
  body.light p.user { background: #f0eee6; }
  pre.tool { white-space: pre-wrap; font: 11px/1.5 ui-monospace, monospace; color: #9a988f; border-left: 2px solid #3d3d3a; margin: 8px 0; padding: 2px 10px; }
  p.moved { font-size: 12px; color: #9a988f; margin: 6px 0; }
  .frame { border: 1px solid #3d3d3a; border-radius: 10px; overflow: hidden; margin: 8px 0; }
  .frame iframe { width: 100%; border: 0; height: 60px; display: block; }
  #panel { position: relative; min-height: 0; display: flex; justify-content: flex-end; padding: 6px 10px; }
  #panel:empty::before { content: "Side panel (empty)"; margin: auto; color: #6b6a64; font-size: 13px; }
  #panel button { font: 12px ui-sans-serif, system-ui; background: none; border: 1px solid #555; color: inherit; border-radius: 6px; padding: 2px 8px; height: 24px; cursor: pointer; }
  .frame.in-panel { position: fixed; top: var(--panel-top); right: 0; bottom: 0; width: var(--panel-width); margin: 0; border-radius: 0; border: 0; border-top: 1px solid #3d3d3a; z-index: 5; }
  .frame.in-panel .slot { height: 100%; }
  button.expand { display: block; margin: 8px 0 -4px auto; font: 12px ui-sans-serif; background: none; border: 1px solid #555; color: inherit; border-radius: 6px; padding: 0 8px; cursor: pointer; }
  .frame.in-panel iframe { height: 100% !important; }
`;

async function stagePage(theme: "light" | "dark", inlineOnly: boolean): Promise<string> {
  const [built, script] = await Promise.all([buildView("show"), hostScript("stage-host.ts")]);
  const config = { html: built.html, theme, inlineOnly };
  return `<!doctype html><html><head><meta charset="utf-8"><title>stage · show</title><style>${PAGE_STYLE}${STAGE_STYLE}</style></head>
<body class="${theme}"><nav><a href="/">views</a><strong>show · stage</strong><span>tools/call goes to the demo server with the stage, in the harness process</span><a class="${inlineOnly ? "on" : ""}" href="/stage?host=claude-code">as Claude Code (inline only, ⤢)</a><a class="${inlineOnly ? "" : "on"}" href="/stage">with MCP fullscreen</a></nav>
<div id="left"><div id="chat"></div><div id="controls"><button id="next"></button><div>What the model reads from the view (ui/update-model-context):</div><div id="context"></div><ol id="log"></ol></div></div>
<div id="panel"></div>
<script>
  const place = () => { const r = document.getElementById("panel").getBoundingClientRect(); document.body.style.setProperty("--panel-top", (r.top + 36) + "px"); document.body.style.setProperty("--panel-width", r.width + "px"); };
  addEventListener("resize", place); addEventListener("load", place); place();
</script>
<script type="application/json" id="harness-config">${JSON.stringify(config).replace(/</g, "\\u003c")}</script>
<script>${script}</script></body></html>`;
}

/**
 * PROTOTYPE (show): the start page lists only show's blocks. The other views stay reachable at
 * /view/<name>, while their tools still bind them, but are not listed.
 */
async function indexPage(): Promise<string> {
  const fixtures = Object.keys(await fixturesFor("show"));
  const links = fixtures.map((name) => `<li><a href="/view/show?fixture=${encodeURIComponent(name)}">${escape(name)}</a></li>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>show blocks</title><style>${PAGE_STYLE} main{padding:16px 32px} ul{padding-left:18px} li{margin:4px 0} h2{font-size:13px;margin:20px 0 6px}</style></head>
<body><nav><strong>show blocks</strong></nav><main>
<h2>Every block, one card each (a scripted chat)</h2>
<ul><li><a href="/stage?script=blocks&host=claude-code&auto">as Claude Code, inline</a></li><li><a href="/stage?script=blocks&auto">with MCP fullscreen</a></li></ul>
<h2>Presets: compositions for common questions</h2>
<ul><li><a href="/stage?script=presets&host=claude-code&auto">one card each, as Claude Code</a></li><li><a href="/stage?script=presets&auto">one card each, with MCP fullscreen</a></li><li><a href="/stage?script=presets&live">one live card, from one preset to the next</a></li><li><a href="/stage?script=presets&live&host=claude-code">one live card, as Claude Code (inline)</a></li></ul>
<h2>A live card that changes in place</h2>
<ul><li><a href="/stage?host=claude-code">as Claude Code, inline</a></li><li><a href="/stage">in the side panel</a></li></ul>
<h2>Fixtures, light and dark</h2>
<ul>${links}</ul>
</main></body></html>`;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://localhost:${PORT}`);
  try {
    if (url.pathname === "/stage/call" && request.method === "POST") {
      const { name, arguments: args } = await readJson(request);
      const client = await stageServer();
      const result = await client.callTool({ name: String(name), arguments: (args ?? {}) as Record<string, unknown> });
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
      return;
    }
    if (url.pathname === "/stage") {
      const html = await stagePage(url.searchParams.get("theme") === "light" ? "light" : "dark", url.searchParams.get("host") === "claude-code");
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(html);
      return;
    }
    const match = url.pathname.match(/^\/view\/([a-z][a-z0-9-]*)$/);
    const theme = url.searchParams.get("theme");
    const themes: Array<"light" | "dark"> = theme === "light" || theme === "dark" ? [theme] : ["light", "dark"];
    const combo = url.pathname.match(/^\/combo\/([a-z]+)$/);
    const html = combo
      ? await comboPage(combo[1], theme === "light" ? "light" : "dark", Number(url.searchParams.get("max")) || undefined, url.searchParams.get("measure") !== "0", Number(url.searchParams.get("w")) || undefined)
      : match ? await viewPage(match[1], url.searchParams.get("fixture"), themes) : url.pathname === "/" ? await indexPage() : null;
    if (html === null) {
      response.writeHead(404).end("not found");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(html);
  } catch (error) {
    console.error(error);
    response.writeHead(500, { "content-type": "text/plain" }).end(String(error instanceof Error ? error.stack : error));
  }
});

server.listen(PORT, () => console.log(`mcp-apps harness: http://localhost:${PORT}`));

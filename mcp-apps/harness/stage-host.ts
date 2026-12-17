/**
 * PROTOTYPE (stage): the harness's /stage page. A chat with a side panel, hosted by ext-apps'
 * AppBridge like host.ts, but every tools/call goes to the real demo server with the stage
 * (show-demo.ts, in the harness process, POST /stage/call). The "agent" is a script: each request
 * calls show or stage_set as a model would, and the page prints what the model would read.
 * Bundled by scripts/harness.mts.
 */
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export interface StagePageConfig {
  html: string;
  theme: "light" | "dark";
  /**
   * As Claude Code's host (2026-12-16): inline only, request-display-mode always answers inline,
   * update-model-context is dropped, a view may not call its own bound tool, and the host's own ⤢
   * expands a card into its side panel while the card still hears "inline".
   */
  inlineOnly?: boolean;
}

interface Request {
  user: string;
  tool: "show" | "stage_set";
  args: Record<string, unknown>;
}

const cost = { version: 1, kind: "metric", measures: [{ measure: "cost", aggregation: "sum" }] };
const errors = {
  version: 1,
  kind: "metric",
  measures: [{ measure: "error_rate", aggregation: "avg" }],
};
const byAgent = { ...cost, dimensions: ["agent"] };
const byModel = { ...cost, dimensions: ["model"] };
const MONTH_AGO = new Date(Date.now() - 30 * 86_400_000).toISOString();

/** What the scripted agent does at each request; `$stage` is the id the first show answered. */
const SCRIPT: Request[] = [
  {
    user: "Keep this week's cost in the side panel while we talk.",
    tool: "show",
    args: {
      stage: true,
      title: "Cost this week",
      blocks: [
        { kind: "number", query: cost, compare: "previous" },
        { kind: "chart", query: cost, chart: "line" },
      ],
    },
  },
  {
    user: "Split it by agent.",
    tool: "stage_set",
    args: {
      stageId: "$stage",
      title: "Cost by agent",
      blocks: [
        { kind: "number", query: cost },
        { kind: "chart", query: byAgent, chart: "line" },
        { kind: "table", query: byAgent },
      ],
    },
  },
  {
    user: "Now by model.",
    tool: "stage_set",
    args: {
      stageId: "$stage",
      title: "Cost by model",
      change: "Now split by model",
      blocks: [
        { kind: "number", query: cost },
        { kind: "chart", query: byModel, chart: "line" },
        { kind: "table", query: byModel },
      ],
    },
  },
  {
    user: "Over the last 30 days.",
    tool: "stage_set",
    args: {
      stageId: "$stage",
      title: "Cost by model",
      change: "Last 30 days",
      blocks: [
        { kind: "number", query: cost, since: MONTH_AGO },
        { kind: "chart", query: byModel, chart: "line", since: MONTH_AGO },
        { kind: "table", query: byModel, since: MONTH_AGO },
      ],
    },
  },
  {
    user: "And the errors?",
    tool: "stage_set",
    args: {
      stageId: "$stage",
      title: "Error rate",
      blocks: [
        { kind: "number", query: errors, compare: "previous" },
        { kind: "chart", query: errors, chart: "line" },
      ],
    },
  },
  {
    user: "Which tools fail?",
    tool: "stage_set",
    args: {
      stageId: "$stage",
      title: "Failing tools",
      blocks: [
        {
          kind: "table",
          query: { kind: "sql", text: "select tool, failed_runs, error_rate from tools" },
        },
        { kind: "health" },
      ],
    },
  },
  {
    user: "Show me the run that failed this morning.",
    tool: "stage_set",
    args: {
      stageId: "$stage",
      title: "The failed refund",
      blocks: [{ kind: "run", traceId: "0257d3a1c9e84b7f9a0e2c4d6b8f1a3e" }],
    },
  },
  {
    user: "Open the cost dashboard.",
    tool: "stage_set",
    args: {
      stageId: "$stage",
      title: "Cost per agent",
      blocks: [{ kind: "dashboard", dashboardId: "d77c1f0e-5a2b-4c3d-9e8f-0a1b2c3d4e5f" }],
    },
  },
  {
    user: "Just give me the health score here in the chat.",
    tool: "show",
    args: { title: "Agent health", blocks: [{ kind: "health" }] },
  },
];

async function callServer(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const response = await fetch("/stage/call", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, arguments: args }),
  });
  return (await response.json()) as CallToolResult;
}

const textOf = (result: CallToolResult) =>
  (result.content ?? [])
    .map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
    .join("\n");

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const config = JSON.parse(
  document.getElementById("harness-config")!.textContent!,
) as StagePageConfig;
const chat = document.getElementById("chat")!;
const panel = document.getElementById("panel")!;
const contextBox = document.getElementById("context")!;
const logBox = document.getElementById("log")!;
let stageId = "";

function log(line: string): void {
  const item = el("li", "", `${new Date().toLocaleTimeString("en-US", { hour12: false })} ${line}`);
  logBox.prepend(item);
  while (logBox.children.length > 60) logBox.lastElementChild?.remove();
}

/** A tool result's card in the chat, as a host mounts it: inline until the view asks for fullscreen. */
async function mountCard(request: Request, result: CallToolResult): Promise<void> {
  const frame = el("section", "frame");
  const slot = el("div", "slot");
  frame.append(slot);
  chat.append(frame);
  let expanded = false;
  const placeholder = el("p", "moved", "Opened in the side panel.");

  const iframe = document.createElement("iframe");
  iframe.sandbox.add("allow-scripts");
  slot.append(iframe);

  let hostContext: McpUiHostContext = {
    theme: config.theme,
    displayMode: "inline",
    availableDisplayModes: config.inlineOnly ? ["inline"] : ["inline", "fullscreen"],
    platform: "web",
    locale: "en-US",
    containerDimensions: { maxHeight: 270 },
    toolInfo: { tool: { name: request.tool, inputSchema: { type: "object" } } },
  };
  const bridge = new AppBridge(
    null,
    { name: "ratel-stage-harness", version: "0.1.0" },
    { openLinks: {}, serverTools: {}, message: { text: {} }, updateModelContext: { text: {} } },
    { hostContext },
  );
  bridge.oncalltool = async (params) => {
    if (config.inlineOnly && params.name === request.tool) {
      log(`view → ${params.name} refused: apps can't call this tool`);
      return {
        isError: true,
        content: [{ type: "text", text: "apps can't call this tool" }],
      } as CallToolResult;
    }
    const answer = await callServer(params.name, params.arguments ?? {});
    const version = (
      answer.structuredContent as { data?: { version?: number; changed?: boolean } } | undefined
    )?.data;
    log(
      `view → ${params.name} ${JSON.stringify(params.arguments)} → v${version?.version}${version?.changed ? " changed" : ""}`,
    );
    return answer;
  };
  bridge.onopenlink = async ({ url }) => {
    log(`open-link ${url}`);
    return {};
  };
  bridge.onmessage = async (params) => {
    log(`message ${JSON.stringify(params.content)}`);
    return {};
  };
  bridge.onupdatemodelcontext = async (params) => {
    if (config.inlineOnly) {
      log("update-model-context (dropped, as Claude Code does)");
      return {};
    }
    const text = (params.content ?? [])
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("\n");
    contextBox.textContent = text;
    log("update-model-context");
    return {};
  };
  bridge.onsizechange = ({ height }) => {
    if (height && hostContext.displayMode === "inline" && !expanded)
      iframe.style.height = `${Math.min(height, 270)}px`;
  };
  bridge.onrequestdisplaymode = async ({ mode: requested }) => {
    if (config.inlineOnly) {
      log(`request-display-mode ${requested} → inline`);
      return { mode: "inline" };
    }
    const mode = requested === "fullscreen" ? "fullscreen" : "inline";
    log(`request-display-mode ${mode}`);
    if (mode === "fullscreen") {
      // One side panel: whatever held it goes back inline, as a host would.
      for (const other of panel.querySelectorAll<HTMLElement>("[data-close]")) other.click();
      frame.classList.add("in-panel");
      frame.after(placeholder);
      panel.append(el("button", "", "close"));
      const close = panel.lastElementChild as HTMLButtonElement;
      close.dataset.close = "";
      close.onclick = () => {
        close.remove();
        void leave();
      };
    }
    if (mode === "inline") {
      panel.querySelector("[data-close]")?.remove();
      frame.classList.remove("in-panel");
      placeholder.remove();
    }
    hostContext = {
      ...hostContext,
      displayMode: mode,
      containerDimensions:
        mode === "fullscreen" ? { height: panel.clientHeight } : { maxHeight: 270 },
    };
    bridge.setHostContext(hostContext);
    return { mode };
  };
  // The host's own close button.
  const leave = async () => {
    frame.classList.remove("in-panel");
    placeholder.remove();
    hostContext = {
      ...hostContext,
      displayMode: "inline",
      containerDimensions: { maxHeight: 270 },
    };
    bridge.setHostContext(hostContext);
  };
  // The host's own ⤢: the same frame in the side panel, still inline for the view.
  if (config.inlineOnly) {
    const expand = el("button", "expand", "⤢");
    expand.title = "Expand (the host's own panel)";
    frame.before(expand);
    expand.onclick = () => {
      expanded = !expanded;
      frame.classList.toggle("in-panel", expanded);
      if (expanded) {
        for (const other of panel.querySelectorAll<HTMLElement>("[data-close]")) other.click();
        frame.after(placeholder);
        const close = el("button", "", "close");
        close.dataset.close = "";
        close.onclick = () => expand.click();
        panel.append(close);
        iframe.style.height = "100%";
      } else {
        panel.querySelector("[data-close]")?.remove();
        placeholder.remove();
        iframe.style.height = "60px";
      }
      log(expanded ? "host ⤢ expanded (still inline)" : "host ⤢ collapsed");
    };
  }
  bridge.oninitialized = () => {
    void bridge.sendToolInput({ arguments: request.args });
    void bridge.sendToolResult(result);
  };
  await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!));
  // ?slow=N: the view's morph timings N times longer, to look at its frames.
  const slow = Number(new URLSearchParams(location.search).get("slow") ?? "");
  // ?probe: the view logs where each unit is, every 50 ms when it changed (devtools console).
  const probe = new URLSearchParams(location.search).has("probe")
    ? `<script>let last="";const t0=performance.now();setInterval(()=>{const units=[...document.querySelectorAll("[data-unit]")].map(e=>{const r=e.getBoundingClientRect();const s=getComputedStyle(e);return e.dataset.unit+" y"+Math.round(r.top)+" h"+Math.round(r.height)+" o"+(+s.opacity).toFixed(2)+(s.position==="absolute"?" abs":"")+(s.transform==="none"?"":" "+s.transform.slice(0,44))}).join(" | ");if(units!==last){last=units;parent.postMessage({probe:Math.round(performance.now()-t0)+"ms | "+units},"*")}},50)</script>`
    : "";
  const head = `${slow > 1 ? `<script>window.__RATEL_SLOW=${slow}</script>` : ""}${probe}`;
  iframe.srcdoc = head ? config.html.replace("<head>", `<head>${head}`) : config.html;
  addEventListener("message", (event) => {
    if (event.data?.probe) console.log("[probe]", event.data.probe);
  });
}

/**
 * ?script=morph: three versions that keep, swap and drop blocks, to watch the card morph between
 * them (an overview, the failing tools, the cost by model), then back to the overview.
 */
const overview: Request["args"] = {
  title: "Overview",
  blocks: [
    { kind: "number", query: cost, compare: "previous" },
    { kind: "number", query: errors, compare: "previous" },
    { kind: "chart", query: cost, chart: "line" },
    { kind: "table", query: byAgent },
  ],
};
const MORPH_SCRIPT: Request[] = [
  { user: "Give me an overview, live.", tool: "show", args: { stage: true, ...overview } },
  {
    user: "Which tools fail?",
    tool: "stage_set",
    args: {
      stageId: "$stage",
      title: "Failing tools",
      blocks: [
        {
          kind: "table",
          query: { kind: "sql", text: "select tool, failed_runs, error_rate from tools" },
        },
        { kind: "health" },
      ],
    },
  },
  {
    user: "Now the cost by model.",
    tool: "stage_set",
    args: {
      stageId: "$stage",
      title: "Cost by model",
      blocks: [
        { kind: "number", query: cost, compare: "previous" },
        { kind: "chart", query: byModel, chart: "line" },
        { kind: "table", query: byModel },
      ],
    },
  },
  { user: "Back to the overview.", tool: "stage_set", args: { stageId: "$stage", ...overview } },
];
if (new URLSearchParams(location.search).get("script") === "morph")
  SCRIPT.splice(0, SCRIPT.length, ...MORPH_SCRIPT);

/**
 * ?script=blocks: one card per block show can draw, then all of them in one card, to look at
 * each one. ?auto presses through the whole script.
 */
const TRACE = "0257d3a1c9e84b7f9a0e2c4d6b8f1a3e";
const DASHBOARD = "d77c1f0e-5a2b-4c3d-9e8f-0a1b2c3d4e5f";
const failing = { kind: "sql", text: "select tool, failed_runs, error_rate from tools" };
const BLOCKS_SCRIPT: Request[] = [
  {
    user: "number: one figure",
    tool: "show",
    args: { title: "Cost", blocks: [{ kind: "number", query: cost }] },
  },
  {
    user: "number × 2, with the change: a stat row",
    tool: "show",
    args: {
      title: "Cost and errors",
      blocks: [
        { kind: "number", query: cost, compare: "previous" },
        { kind: "number", query: errors, compare: "previous" },
      ],
    },
  },
  {
    user: "chart: spark",
    tool: "show",
    args: { blocks: [{ kind: "chart", title: "Cost", query: cost, chart: "spark" }] },
  },
  {
    user: "chart: line",
    tool: "show",
    args: { blocks: [{ kind: "chart", title: "Cost per day", query: cost, chart: "line" }] },
  },
  {
    user: "chart: bar",
    tool: "show",
    args: { blocks: [{ kind: "chart", title: "Cost per day", query: cost, chart: "bar" }] },
  },
  {
    user: "table: a query by a dimension",
    tool: "show",
    args: { blocks: [{ kind: "table", title: "Cost by agent", query: byAgent }] },
  },
  {
    user: "table: RQL",
    tool: "show",
    args: { blocks: [{ kind: "table", title: "Failing tools", query: failing }] },
  },
  { user: "run: one trace", tool: "show", args: { blocks: [{ kind: "run", traceId: TRACE }] } },
  {
    user: "health: the agent's score and issues",
    tool: "show",
    args: { blocks: [{ kind: "health" }] },
  },
  {
    user: "dashboard: a saved one",
    tool: "show",
    args: { blocks: [{ kind: "dashboard", dashboardId: DASHBOARD }] },
  },
  {
    user: "four in one card (show takes at most four)",
    tool: "show",
    args: {
      title: "Cost this week",
      blocks: [
        { kind: "number", query: cost, compare: "previous" },
        { kind: "number", query: errors, compare: "previous" },
        { kind: "chart", title: "Cost per day", query: cost, chart: "line" },
        { kind: "table", title: "Cost by model", query: byModel },
      ],
    },
  },
  {
    user: "a stat beside the health, and a run",
    tool: "show",
    args: {
      title: "How the agent is doing",
      blocks: [
        { kind: "number", query: errors, compare: "previous" },
        { kind: "health" },
        { kind: "run", traceId: TRACE },
      ],
    },
  },
  {
    user: "cards: what the agent asks of me, to act on in the card",
    tool: "show",
    args: { title: "Needs you", blocks: [{ kind: "cards" }] },
  },
];
if (new URLSearchParams(location.search).get("script") === "blocks")
  SCRIPT.splice(0, SCRIPT.length, ...BLOCKS_SCRIPT);

/**
 * ?script=presets: compositions a model would pick for common questions, one card each.
 * ?script=presets&live: the same compositions as one live card that changes from one to the next.
 */
const metric = (measure: string, aggregation = "sum", dimensions?: string[]) => ({
  version: 1,
  kind: "metric",
  measures: [{ measure, aggregation }],
  ...(dimensions ? { dimensions } : {}),
});
const latency = metric("latency", "p95");
const traces = metric("trace_count", "count");
const tokens = metric("tokens");
const errorsByAgent = metric("error_rate", "avg", ["agent"]);
const PRESETS: { name: string; ask: string; title?: string; blocks: unknown[] }[] = [
  {
    name: "Headline",
    ask: "How much did we spend this week?",
    title: "Cost this week",
    blocks: [{ kind: "number", query: cost, compare: "previous" }],
  },
  {
    name: "Figure and trend",
    ask: "Is the cost going up?",
    title: "Cost this week",
    blocks: [
      { kind: "number", query: cost, compare: "previous" },
      { kind: "chart", title: "Cost per day", query: cost, chart: "spark" },
    ],
  },
  {
    name: "KPI row",
    ask: "How is the agent doing, in numbers?",
    title: "This week",
    blocks: [
      { kind: "number", query: traces, compare: "previous" },
      { kind: "number", query: cost, compare: "previous" },
      { kind: "number", query: errors, compare: "previous" },
      { kind: "number", query: latency, compare: "previous" },
    ],
  },
  {
    name: "Trend",
    ask: "Show me the cost day by day.",
    title: "Cost per day",
    blocks: [
      { kind: "number", query: cost, compare: "previous" },
      { kind: "chart", title: "Cost per day", query: cost, chart: "line" },
    ],
  },
  {
    name: "Breakdown",
    ask: "Which agent costs the most?",
    title: "Cost by agent",
    blocks: [
      { kind: "number", query: cost, compare: "previous" },
      { kind: "chart", title: "Cost by agent", query: byAgent, chart: "line" },
      { kind: "table", title: "Cost by agent", query: byAgent },
    ],
  },
  {
    name: "Top list",
    ask: "Which tools fail?",
    title: "Failing tools",
    blocks: [
      { kind: "number", query: errors, compare: "previous" },
      { kind: "table", title: "Failing tools", query: failing },
    ],
  },
  {
    name: "Health check",
    ask: "Is the agent healthy?",
    title: "Agent health",
    blocks: [
      { kind: "number", query: errors, compare: "previous" },
      { kind: "number", query: latency, compare: "previous" },
      { kind: "health" },
    ],
  },
  {
    name: "Incident",
    ask: "Why did errors spike? Show me a failing run.",
    title: "Errors this week",
    blocks: [
      { kind: "number", query: errors, compare: "previous" },
      { kind: "chart", title: "Error rate by agent", query: errorsByAgent, chart: "bar" },
      { kind: "run", traceId: TRACE },
    ],
  },
  {
    name: "Usage",
    ask: "How many tokens are we burning?",
    title: "Tokens this week",
    blocks: [
      { kind: "number", query: tokens, compare: "previous" },
      { kind: "number", query: traces, compare: "previous" },
      { kind: "chart", title: "Tokens per day", query: tokens, chart: "bar" },
    ],
  },
  {
    name: "Needs you",
    ask: "Is there anything I should decide?",
    title: "Needs you",
    blocks: [{ kind: "cards" }],
  },
  {
    name: "Dashboard",
    ask: "Open the weekly dashboard.",
    blocks: [{ kind: "dashboard", dashboardId: DASHBOARD }],
  },
];
const LIVE = new URLSearchParams(location.search).has("live");
const PRESETS_SCRIPT: Request[] = PRESETS.map(({ name, ask, title, blocks }, at) => ({
  user: `${name}: “${ask}”`,
  tool: LIVE && at > 0 ? "stage_set" : "show",
  args: {
    ...(LIVE && at > 0 ? { stageId: "$stage", change: name } : {}),
    ...(LIVE && at === 0 ? { stage: true } : {}),
    ...(title ? { title } : {}),
    blocks,
  },
}));
if (new URLSearchParams(location.search).get("script") === "presets")
  SCRIPT.splice(0, SCRIPT.length, ...PRESETS_SCRIPT);

let next = 0;
const button = document.getElementById("next") as HTMLButtonElement;

function label(): void {
  const request = SCRIPT[next];
  button.textContent = request ? `Ask: “${request.user}”` : "Done (reload to start again)";
  button.disabled = !request;
}

button.onclick = async () => {
  const request = SCRIPT[next++];
  label();
  if (!request) return;
  chat.append(el("p", "user", request.user));
  const args = JSON.parse(
    JSON.stringify(request.args).replace(/"\$stage"/g, JSON.stringify(stageId)),
  ) as Record<string, unknown>;
  const result = await callServer(request.tool, args);
  const id = (result.structuredContent as { data?: { stageId?: string } } | undefined)?.data
    ?.stageId;
  if (request.tool === "show" && id) stageId = id;
  chat.append(
    el(
      "pre",
      "tool",
      `${request.tool}(${JSON.stringify(args).slice(0, 140)}…)\n\n${textOf(result)}`,
    ),
  );
  // Only a tool bound to a view draws a card: show is, stage_set is not.
  if (request.tool === "show" && !result.isError) await mountCard(request, result);
  const decided = (
    result.structuredContent as
      | { data?: { applied?: boolean; reason?: string; views?: string } }
      | undefined
  )?.data;
  if (request.tool === "stage_set" && decided?.applied !== undefined)
    chat.append(
      el(
        "p",
        "decision",
        `decision: ${decided.applied ? "edit" : "new card"} (${decided.reason}; views ${decided.views})`,
      ),
    );
  // The server did not change a card the person cannot see: as a model would, continue the
  // stage in a new card with show and the same stageId, title and blocks.
  const applied = (result.structuredContent as { data?: { applied?: boolean } } | undefined)?.data
    ?.applied;
  if (request.tool === "stage_set" && applied === false) {
    const { change: _change, ...rest } = args;
    const again: Request = { user: request.user, tool: "show", args: rest };
    const drawn = await callServer("show", rest);
    chat.append(
      el("pre", "tool", `show(${JSON.stringify(rest).slice(0, 140)}…)\n\n${textOf(drawn)}`),
    );
    if (!drawn.isError) await mountCard(again, drawn);
  }
  chat.scrollTop = chat.scrollHeight;
};
label();

// ?auto: press through the whole script, one request after the other.
if (new URLSearchParams(location.search).has("auto"))
  void (async () => {
    while (next < SCRIPT.length) {
      await (button.onclick as () => Promise<void>)();
      await new Promise((done) => setTimeout(done, 300));
    }
  })();

/**
 * The dev harness's host: ext-apps' own AppBridge, the reference host side of
 * MCP Apps, driving each view frame with a fixture instead of a server.
 * Bundled by scripts/harness.mts; the page embeds its config.
 */

import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { MAP_ATLASES, type MapName } from "@/lib/mcp/apps/map-atlases";
import { VIEW_META_KEY } from "@/lib/mcp/apps/types";
import { MAP_SHAPES_TOOL } from "../shell/map-shapes";
import type { ViewFixture } from "../shell/types";

export interface HarnessFrame {
  theme: "light" | "dark";
  fixture: ViewFixture;
  /** PROTOTYPE (show): the assistant's text before this card, in a chat page. */
  before?: string;
  /** PROTOTYPE (show): a user message before this card. */
  user?: string;
}

export interface HarnessConfig {
  view: string;
  html: string;
  frames: HarnessFrame[];
  /** PROTOTYPE (show): the host's inline maxHeight; past it the frame is cut, as Claude cuts. */
  maxHeight?: number;
  /** PROTOTYPE (show): text after the last card. */
  after?: string;
  chat?: boolean;
}

const FULLSCREEN_HEIGHT = 820;

function log(frame: HTMLElement, line: string): void {
  const list = frame.querySelector("[data-log]");
  if (!list) return;
  const item = document.createElement("li");
  item.textContent = line;
  list.prepend(item);
}

async function mountFrame(
  container: HTMLElement,
  config: HarnessConfig,
  frame: HarnessFrame,
): Promise<void> {
  if (frame.user) {
    const user = document.createElement("p");
    user.className = "user";
    user.textContent = frame.user;
    container.append(user);
  }
  if (frame.before) {
    const text = document.createElement("p");
    text.className = "say";
    text.textContent = frame.before;
    container.append(text);
  }
  const shell = document.createElement("section");
  shell.className = `frame frame-${frame.theme}`;
  shell.innerHTML = config.chat
    ? `<div class="slot"></div><div class="measure"></div>`
    : `<header>${frame.theme}</header><div class="slot"></div><ol data-log></ol>`;
  container.append(shell);

  const iframe = document.createElement("iframe");
  // As a host loads it: no same-origin, scripts only.
  iframe.sandbox.add("allow-scripts");
  iframe.title = `${config.view} (${frame.theme})`;
  shell.querySelector(".slot")!.append(iframe);

  const { fixture } = frame;
  let hostContext: McpUiHostContext = {
    theme: frame.theme,
    displayMode: "inline",
    availableDisplayModes: ["inline", "fullscreen"],
    platform: "web",
    locale: "en-US",
    containerDimensions: { maxHeight: config.maxHeight ?? 4000 },
    toolInfo: { tool: { name: fixture.tool, inputSchema: { type: "object" } } },
  };
  const bridge = new AppBridge(
    null,
    { name: "ratel-harness", version: "0.1.0" },
    { openLinks: {}, serverTools: {}, message: { text: {} }, updateModelContext: { text: {} } },
    { hostContext },
  );
  bridge.oncalltool = async (params) => {
    log(shell, `tools/call ${params.name} ${JSON.stringify(params.arguments ?? {})}`);
    // A fixture whose input names a project is a signed-in person's call (OAuth): the server
    // refuses their calls without one (lib/mcp/dispatch.ts resolveScope), and so does the harness.
    if (
      typeof fixture.input?.projectId === "string" &&
      typeof params.arguments?.projectId !== "string"
    ) {
      const message =
        "projectId is required for this operation. Call list_projects to see the projects you can reach.";
      return {
        isError: true,
        content: [{ type: "text", text: message }],
        structuredContent: { ok: false, error: "invalid_params", message },
      } as CallToolResult;
    }
    // A map's shapes, as the server's get_map_shapes answers them (lib/mcp/operations/map-shapes.ts).
    if (params.name === MAP_SHAPES_TOOL) {
      const map = MAP_ATLASES[params.arguments?.map as MapName];
      if (map)
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ ok: true, data: { map: params.arguments?.map } }),
            },
          ],
          structuredContent: { ok: true, data: { map: params.arguments?.map } },
          _meta: { [VIEW_META_KEY]: (await map.load()).default },
        } as CallToolResult;
    }
    const answer = fixture.calls?.[params.name];
    return (answer ?? {
      isError: true,
      content: [{ type: "text", text: `No fixture answers ${params.name}` }],
      structuredContent: {
        ok: false,
        error: "not_found",
        message: `No fixture answers ${params.name}.`,
      },
    }) as CallToolResult;
  };
  bridge.onopenlink = async ({ url }) => {
    log(shell, `open-link ${url}`);
    return {};
  };
  bridge.onmessage = async (params) => {
    log(shell, `message ${JSON.stringify(params.content)}`);
    return {};
  };
  bridge.onupdatemodelcontext = async (params) => {
    log(shell, `model-context ${JSON.stringify(params.content ?? params.structuredContent)}`);
    return {};
  };
  // Fullscreen is a fixed frame the view fills (and scrolls inside); inline grows with the view.
  let mode: "inline" | "fullscreen" = "inline";
  bridge.onsizechange = ({ height }) => {
    log(shell, `size-changed ${height}`);
    const cap = config.maxHeight ?? 4000;
    if (height && mode === "inline") iframe.style.height = `${Math.min(height, cap)}px`;
    if (height && mode === "inline") {
      shell.dataset.height = String(height);
      const measure = shell.querySelector(".measure");
      if (measure) measure.textContent = `${height} px${height > cap ? ` · cut at ${cap}` : ""}`;
    }
  };
  bridge.onrequestdisplaymode = async ({ mode: requested }) => {
    log(shell, `request-display-mode ${requested}`);
    mode = requested === "fullscreen" ? "fullscreen" : "inline";
    shell.classList.toggle("frame-fullscreen", mode === "fullscreen");
    if (mode === "fullscreen") iframe.style.height = `${FULLSCREEN_HEIGHT}px`;
    hostContext = {
      ...hostContext,
      displayMode: mode,
      containerDimensions:
        mode === "fullscreen"
          ? { height: FULLSCREEN_HEIGHT }
          : { maxHeight: config.maxHeight ?? 4000 },
    };
    bridge.setHostContext(hostContext);
    return { mode };
  };
  bridge.oninitialized = () => {
    log(shell, "initialized");
    if (fixture.input) void bridge.sendToolInput({ arguments: fixture.input });
    if (fixture.cancelled) void bridge.sendToolCancelled(fixture.cancelled);
    else if (fixture.result) void bridge.sendToolResult(fixture.result as CallToolResult);
  };

  await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!));
  iframe.srcdoc = config.html;
}

const config = JSON.parse(document.getElementById("harness-config")!.textContent!) as HarnessConfig;
const container = document.getElementById("frames")!;
void (async () => {
  for (const frame of config.frames) await mountFrame(container, config, frame);
  if (config.after) {
    const text = document.createElement("p");
    text.className = "say";
    text.textContent = config.after;
    container.append(text);
  }
})();

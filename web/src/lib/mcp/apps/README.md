# MCP Apps on the Ratel MCP server

The interactive view for MCP hosts (Claude, ChatGPT, VS Code…), per the MCP Apps
extension (SEP-1865). Behind the `mcpApps` flag (`flag.ts`; `flags.mcpApps` in `web/src/config.ts`), one switch
for the whole deployment: on by default in the open-source edition
(`OSS_DEFAULT_ON` in `lib/contracts/feature-flags.ts`) and off by default in the others.
`FF_MCP_APPS=0` turns it off. With it off the server is exactly
what it was: `route-handler.apps.test.ts` pins initialize, tools/list and
resources/list against `../__fixtures__/flag-off-protocol.json`.

## How it fits

- **The view** is built from `mcp-apps/views/show/` (the `@ratel/mcp-apps` package) into one
  self-contained HTML document (`pnpm --filter @ratel/mcp-apps build`). It is the card of the
  `show` tool, the only view. The build writes
  `mcp-apps/dist/views.json` (gitignored): an array of
  `McpAppView` (`types.ts`): `{ view, title?, description?, html, bindings[] }`.
- **Bindings** live next to the view in `views/show/bindings.ts`: the tools it
  renders (`show`), each with an optional view-specific `config`. The server never reads `config`.
- **Load** (`load.ts`): read once per process and checked against every tool
  the server can register (`catalog.ts`). A binding to a tool that does not
  exist, or a tool bound to two views, throws `McpAppCatalogError`; tests and
  the build fail on it. At request time a failed load is logged and reported,
  and the caller gets the server without views.
- **Serve** (`../server.ts`): each view is a resource `ui://ratel/<view>`,
  `text/html;profile=mcp-app`, over the same `POST /api/mcp` and the same auth,
  rate limits and launch access as tools. A bound tool's `_meta` gains
  `ui.resourceUri` next to its `sh.ratel/stage`. `resources/read` outcomes are
  logged (`mcp resource read`, `mcp resource read refused`).
- **Clients** (`client-views.ts`): the server is stateless, so whether a client
  shows views travels in the session id issued at its `initialize`
  (`ratel-views-<uuid>`), or in the capabilities a request carries.
- **Map shapes** (`map-atlases.ts`): the atlases a map draws are not in the view's HTML. A view reads
  one through the app-only `get_map_shapes` (`../operations/map-shapes.ts`) when it first draws a
  map; the shapes come in the result's `_meta`, as an app-only tool's result always does for a
  client that shows views.

## How a view receives its binding config

The config is **baked into the view** and **picked by tool name**:

1. The view bundle imports its own `bindings.ts`, so every binding's config is
   in the HTML. Nothing extra travels with each tool result.
2. The bridge picks the binding by the tool that rendered it: first the host's
   `ui/initialize` `hostContext.toolInfo.tool.name`; when a host does not send
   it, the tool result's `_meta["sh.ratel/binding"]` (`{ view, tool }`), which
   the server sets on every bound tool's result while the switch is on.

The result's text content and `structuredContent` are unchanged; the view reads
its data from `structuredContent`.

## The view's own model

Some tools load more for the view than the model needs (get_dashboard's grid,
get_agent_health's Health score, which `show`'s blocks read): `OperationResult.view`. The server puts it in
the result's `_meta["sh.ratel/view"]`, never in content or `structuredContent`,
because hosts pass those two to the model and `_meta` only to the view. So
content and `structuredContent` are byte-identical with the switch on or off.
The shell (`mcp-apps/shell/state.ts` readToolResult) puts it back on the result
a view sees as `result.view`, for results from the host and from the view's own
tool calls alike.

## Tools for views only

Two kinds of tool exist only for views, and a client without views never lists them:

- **App-only** (`appOnly`): the view's own read, such as `get_map_shapes`. Listed with the
  switch on, marked `_meta.ui.visibility: ["app"]`, so the host keeps it from the model.
- **Views-only** (`viewsOnly`): `show` (`../operations/show.ts`), a tool the model calls to draw
  its view. Listed only to a client that shows views (`client-views.ts`), with the switch on and
  the tool bound to a built view (`../server.ts`). The flag-off surface, a client without views and
  the project's agent (`lib/agents/tools/toolset.ts`) do not have it.

`listedWithoutViews` (`../registry.ts`) is the test for both; the tool counts and the flag-off
fixtures leave them out.

## Adding a figure

A new figure is a block of `show`: its schema and its reader in `../show/blocks.ts`, its drawing in
`mcp-apps/views/show/main.tsx`. No tool other than `show` is bound to the view.

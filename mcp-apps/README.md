# MCP Apps views

The view the Ratel MCP server shows inside MCP hosts (Claude, ChatGPT,
VS Code…): the card of the `show` tool, built from the console's own design
system (`@ratel/design-system`). The server side (resources, tool binding, the
`mcpApps` flag) is in `web/src/lib/mcp/apps/README.md`. This folder is
the `@ratel/mcp-apps` workspace package: web/ depends on it and reads only its
built `dist/views.json`.

```
mcp-apps/
├── shell/            the view's side of the host protocol
│   ├── host-client.ts  the MCP Apps wire protocol, View side (no zod; see the file)
│   ├── bridge.tsx      <RatelViewProvider>, useRatelView(): state, binding, callTool,
│   │                   openInConsole, askAgent, setContext; host theme → data-theme
│   ├── host-adapt.ts   where hosts differ: frame size and insets, display modes,
│   │                   unsupported tools/call, open-link, message
│   ├── state.ts        the view's states as a reducer (connecting, partial, waiting,
│   │                   ready, error, cancelled) over Ratel's result envelope
│   ├── map-shapes.ts   a map's shapes, read through the app-only get_map_shapes when drawn
│   ├── view-frame.tsx  skeleton, error and cancelled rendered the DS way
│   ├── view.css        web/src/app/globals.css + the light set of the --ds-* tokens
│   │                   (ee/src left out of its class scan)
│   └── shims/          next/link, next/navigation and next/dynamic, the only next/* a view reaches
├── harness/          the dev harness's host (ext-apps' AppBridge), its chat pages
│                     (combos.ts, stage-host.ts) and the demo server of show
│                     (show-demo.ts; show-http.mts and show-server.mts serve it)
├── scripts/          build.mts (the view build), harness.mts (the dev harness)
├── index.mjs         VIEWS_PATH: where the build writes dist/views.json
├── views/show/
│   ├── main.tsx        mountView({ name, bindings }, <View />): the card and its blocks
│   ├── morph.ts        how a pinned card's blocks match between two versions
│   ├── dashboard/      the console's dashboard grid, read-only, for a dashboard block
│   ├── bindings.ts     default export: { title, description, bindings[] }
│   └── fixtures.ts     default export: scenarios for the harness
└── dist/             built output (gitignored): show.html, views.json
```

## Commands

- `pnpm --filter @ratel/mcp-apps build` builds the view into `dist/show.html` (script and
  styles inlined, nothing fetched) and `dist/views.json` (what the server serves).
  web's `build`, `dev`, `typecheck` and `test` run it first (`pnpm mcp-apps:build` there).
  web reads only `dist/views.json`, through this package's `VIEWS_PATH` (`index.mjs`).
- `pnpm --filter @ratel/mcp-apps test` builds the view, then runs this package's tests.
- `pnpm --filter @ratel/mcp-apps typecheck`: the views import the console's code as `@/`
  (`../web/src`, `tsconfig.json`), as the private modules do.
- `pnpm --filter @ratel/mcp-apps dev` opens the harness on `http://localhost:4180`: scripted chats
  that call `show` (inline and pinned), and each fixture in light and dark side by side, rebuilt on
  every reload.

## Try it in Claude Desktop (local)

Upstream's one-command setup (`scripts/mcp-apps-local.mts`) is not here yet: it
seeds through demo scripts this repo does not carry. By hand:

- turn the `mcpApps` flag on (`FF_MCP_APPS=1`, or `RATEL_EXPERIMENTAL_FEATURES=1`) in
  `web/.env.local` and start the app (`pnpm --filter @ratel/platform dev`);
- seed a project with runs (`pnpm --filter @ratel/platform seed`) and create a
  project API key for it in the console;
- copy the Claude Desktop entry from the project's Integrations page (it runs
  `mcp-remote`, which bridges Claude Desktop's stdio to `<app>/api/mcp`), merge
  it into `mcpServers` in `claude_desktop_config.json`, quit Claude Desktop (⌘Q)
  and open it again.

The key lives only in your local database and that config; never commit it.

In a new chat with the server on, ask "How did my Ratel agent do this week? Show me the key
figures." The agent calls `show` with the blocks it picked.

## Rules

- Import `@ratel/design-system/*` directly. When a DS component does not work in a
  view, make the component more portable; never copy it here
  (`build.test.ts` checks).
- The view stays under the `budgetKb` its `bindings.ts` declares (870 KB while a card has two looks, with the console's
  `WidgetBody` and dashboard grid), plus the shared allowance in `build.test.ts`. The budget is
  ours, a guard against size regressions, not a host limit. A new dependency must earn its bytes.
- The view reads its data from the result's `structuredContent` (the
  `{ ok, data, truncated?, … }` envelope) and its model from `_meta["sh.ratel/view"]`.
- A link to a console page (`/projects/…`) opens on this app's console (the
  origin the server writes into the view, else app.ratel.sh) through the
  host; `?peek=` links stay in the view. Such a link never navigates the view,
  so the shim's `useLinkStatus` is never pending.
- Fonts: the console's Geist comes from next/font, which a view cannot load.
  The build inlines Geist and Geist Mono from the `geist` package, cut to the
  latin range and weights 400–600 (~62 KB of base64 for both).

## Host differences

Hosts fill the optional parts of the host context differently and support
different requests; `shell/host-adapt.ts` absorbs that, so views never test
for a host:

- Theme: a view follows the host's light or dark theme and nothing else of
  its styles: no host fonts, page color or variables. It looks like the
  console, in Geist on the console's app surface.
- Size: `--host-height` (fullscreen), `--host-max-height`, `--host-width`, and
  `--host-safe-*` insets; a value the host stops sending is removed.
- Display modes: the views declare inline and fullscreen at `ui/initialize`;
  a mode the host did not offer is never requested.
- tools/call: a host without it reads as `host_unsupported` (or
  `host_timeout`), not as a failed tool.
- open-link falls back to a new window where the host has none; a host that
  refuses is final. `askAgent` and `setContext` resolve to false, never throw.

## Dashboards and maps

A dashboard block opens the console's own grid full screen (`views/show/dashboard`), read-only,
from the widgets and results that `get_dashboard` puts in its `view`. A widget with a group-by is a
list of its values, each with its traces and its numbers in one line (`groups-table.tsx`). Clusters
are a table with a link to the console: the Intents map's drawings bring about 150 KB.

A map's shapes (`us-atlas`, `world-atlas`, about 220 KB) are not in the view. The console's
`GeographyChart` loads them with `import()`, in a chunk of their own; the build swaps each atlas for
a module whose import waits for `get_map_shapes`, an app-only tool that returns the shapes in
`_meta` (`scripts/build.mts`, `shell/map-shapes.ts`, `web/src/lib/mcp/apps/map-atlases.ts`). The
view reads a map once, the first time it draws it.

The view runs on Preact (`preact/compat`, about 15 KB) instead of react-dom (about
210 KB): `scripts/build.mts` aliases `react` and `react-dom`. `RATEL_VIEW_RUNTIME=react` builds them
on React, to compare.

`shell/shims/zod.ts` and `node-crypto.ts` stand in for `zod` and `node:crypto` in the view: the
console's modules declare schemas as they load, and a view parses nothing.
`shell/shims/link-selection.ts` and `link-pending.tsx` stand in for the design system's selection
that moves on click (`scripts/build.mts`), and `shell/view.css` leaves `link-selection.ts` out of
Tailwind's scan: the view's links never navigate its frame, so no link is ever pending. That keeps
about 2 KB of classes and CSS out of the view.
`shell/shims/menu.tsx` stands in for the design system's `Menu`: the short menu of a card, with its
keys, without Base UI's menu (~90 KB).
`shell/shims/rql-table.tsx` draws the rows of an RQL widget as plain cells, in place of the console's
`RqlTable`, which links, sorts and reads the records of Traces.
`shell/shims/card-drawings.tsx` and `card-bodies.tsx` stand in for the pictures and the evidence that a
card reads from the project: a view reads neither, so a card has only the ring of a fix's test there.
With the look `deck`, `card-plates.ts` has the engraved ring and no other plate, and `card-landscape.tsx`
draws nothing: a view never gets a setup card. Inline, the cards are the pile of the floating agent with
a short card (`data-short-cards`), so its actions show under the 260 px of the frame. Open, or in a frame
under 480 px, the card keeps that height: it has no picture there, and its words scroll.

## The show card

The card of the `show` tool (`web/src/lib/mcp/operations/show.ts`), from the blocks the
  server read (`web/src/lib/mcp/show/blocks.ts`) in the result's `view`, one under the other.
  Consecutive numbers and sparks share one row of up to four stats; a lone stat and a health block
  share a row when the card is 600 px wide or more. A chart or a table that carries the console's
  widget draws with `WidgetBody`; a run is its status, totals and a strip of its steps; health is its
  score and top issues, each with "Ask to fix"; a dashboard is its first numbers. Before the result
  arrives, a skeleton sized from each block's kind in the arguments (`tool-input`).
  The card reports its own height to the host (`size-changed`), at most 260 px (`INLINE_BUDGET` in
  `main.tsx`). When the blocks and the footer fit, the footer shows the sources and one console
  link; when only the blocks fit, there is no footer; a taller card stops at 260 px, scrolls inside,
  and its footer's "Show all" opens it full screen. A run's steps and a dashboard's grid
  (`views/show/dashboard`) open full screen on a click; a host without fullscreen
  keeps the card inline. Its fixtures in the harness: `number`, `spark`, `chart`, `table`, `run`,
  `dashboard`, `health`, cards of several blocks, `tallest card` and `loading`.

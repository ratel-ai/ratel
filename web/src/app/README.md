# app

The Next.js App Router tree of the platform: pages, layouts and route handlers.

| Path | What it holds |
|---|---|
| `layout.tsx` | the root layout: the html document, the browser config script and the edition's provider, read per request |
| `page.tsx` | `/`: redirects to the project the reader was last in, else onboarding |
| `(console)/` | every console page, under one shell (`(console)/layout.tsx`). Gated areas are nested route groups whose layout calls `notFound()` when their flag is off: `(evals-gate)`, `(sandbox-gate)`, `(sentiment-gate)` (Sentiment analysis, `sentimentAnalysis`) and `(connect-gate)` (`/connect`, `agentConnect`). `(repositories-gate)` (Settings > Repositories, on for every project) takes the project and settings layouts itself. `(session-replay)` and `(stage-spine)` (Tasks and Ship) group pages whose layouts take the project layout themselves |
| `(report)/`, `share/` | the health report and the shared links, outside the console shell |
| `onboarding/`, `maintenance/` | the page before the project exists: one card alone, the welcome card (`WelcomeCard`: the project's name, the workspace's name under it for the person who made the workspace, and the fields of the edition; "See how I work" opens an example beside it; each visit starts with an empty form, `FreshVisit`) or a step that the edition put before it, drawn by `screen.tsx` with the edition's backdrop and access gate. With the look `deck` the step is a card of the setup deck with its form beside it, under the line "Getting started" (`SetupPage`), in the place that the Overview gives the next card. It also starts the sample project of an organization with no project, after its response. `onboarding/[projectId]?step=<id>`, the addresses of the pages before the cards, redirect to the Overview or to the page that does the step (`lib/console/onboarding/plan/address.ts`). `actions.ts`: the server actions of the welcome card and of the setup cards; and the page shown while a workspace is on hold |
| `api/` | route handlers: the REST and MCP endpoints, cron, and the GitHub webhook |
| `init.sh/` | `GET /init.sh`: `ratel connect` in POSIX sh for a machine without Node (`lib/console/connect/init-script.ts`) |
| `(ee)/` | the Cloud edition's routes, copied from `ee/src` by `scripts/link-ee.mjs`; git-ignored |
| `not-found.tsx`, `error.tsx`, `global-error.tsx` | the root not-found and error pages |
| `cache-components.test.ts`, `streamed-status.test.ts` | checks for pages under Cache Components |

A console page draws its own header at once: its default export is synchronous and draws the
header (`ConsoleHeader`) outside every `<Suspense>`, then the body in a `<Suspense>` whose fallback
is the body's skeleton. When several pages share the header, their `layout.tsx` draws it (project
and organization Settings, a sandbox's sections). A part of the header that is data has its own small Suspense. There is
no `loading.tsx`: one would show its skeleton for every page below it. A page that only redirects
needs no boundary. `lib/console/loading-skeletons.test.ts` checks every page and fails on a
`loading.tsx`; its `HEADER_IN_SKELETON` list names the pages that still draw their header inside
their skeleton.

A page that is not found, gated off or not allowed answers HTTP 200 with the not-found page and a
`noindex` tag, because the shell streams first. Do not split a route group out of `(console)` or
add a proxy only to get a real 404 or 307. Route handlers keep their real statuses. See
[ADR 0023](../../../docs/adr/0023-streamed-not-found.md).

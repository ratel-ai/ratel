# app

The Next.js App Router tree of the platform: pages, layouts and route handlers.

| Path | What it holds |
|---|---|
| `layout.tsx` | the root layout: the html document, the browser config script and the edition's provider, read per request |
| `page.tsx` | `/`: redirects to the project the reader was last in, else onboarding |
| `(console)/` | every console page, under one shell (`(console)/layout.tsx`). Gated areas are nested route groups whose layout calls `notFound()` when their flag is off: `(evals-gate)`, `(sandbox-gate)`, `(repositories-gate)`, `(eval-gate)`. `(session-replay)` and `(stage-spine)` (Tasks and Ship) group pages whose layouts take the project layout themselves |
| `(report)/`, `share/` | the health report and the shared links, outside the console shell |
| `onboarding/`, `maintenance/` | project creation, and the page shown while a workspace is on hold |
| `api/` | route handlers: the REST and MCP endpoints, cron, and the GitHub webhook |
| `(ee)/` | the Cloud edition's routes, copied from `ee/src` by `scripts/link-ee.mjs`; git-ignored |
| `not-found.tsx`, `error.tsx`, `global-error.tsx` | the root not-found and error pages |
| `cache-components.test.ts`, `streamed-status.test.ts` | checks for pages under Cache Components |

A page that is not found, gated off or not allowed answers HTTP 200 with the not-found page and a
`noindex` tag, because the shell streams first. Do not split a route group out of `(console)` or
add a proxy only to get a real 404 or 307. Route handlers keep their real statuses. See
[ADR 0021](../../../docs/adr/0021-streamed-not-found.md).

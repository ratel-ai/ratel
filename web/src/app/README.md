# app

The Next.js App Router tree of the platform: pages, layouts and route handlers.

| Path | What it holds |
|---|---|
| `layout.tsx` | the root layout: the html document, the browser config script and the edition's provider, read per request |
| `page.tsx` | `/`: redirects to the project the reader was last in, else onboarding |
| `(console)/` | every console page, under one shell (`(console)/layout.tsx`). Gated areas are nested route groups whose layout calls `notFound()` when their flag is off: `(evals-gate)`, `(sandbox-gate)`. `(repositories-gate)` (Settings > Repositories, on for every project) takes the project and settings layouts itself. `(session-replay)` and `(stage-spine)` (Tasks and Ship) group pages whose layouts take the project layout themselves |
| `(report)/`, `share/` | the health report and the shared links, outside the console shell |
| `onboarding/`, `maintenance/` | project creation (`CreateProjectForm`, the naming step, the flow's first, while `onboardingFlow` is on for the organization, with the workspace's name above the project's for the person who made the workspace, on its first project; `LegacyCreateProjectForm`, the step from before, while it is off); the naming page also starts the sample project of an organization with no project, after its response; then, with the switch on, `onboarding/[projectId]?step=<id>`: the steps of the first run one at a time (sandbox and evals only when asked for by their address), with the pill that follows the first trace and the funnel event of each step shown (`trackOnboardingStepAction`), centred on the edition's backdrop, which gets the flow's level and the step (its `layout.tsx` draws the card, so the card stays mounted from one step to the next, and checks the switch and the project); and the page shown while a workspace is on hold |
| `api/` | route handlers: the REST and MCP endpoints, cron, and the GitHub webhook |
| `init.sh/` | `GET /init.sh`: `ratel connect` in POSIX sh for a machine without Node (`lib/console/connect/init-script.ts`) |
| `(ee)/` | the Cloud edition's routes, copied from `ee/src` by `scripts/link-ee.mjs`; git-ignored |
| `not-found.tsx`, `error.tsx`, `global-error.tsx` | the root not-found and error pages |
| `cache-components.test.ts`, `streamed-status.test.ts` | checks for pages under Cache Components |

A console page draws its own header at once: its default export is synchronous and returns a
`<Suspense>` whose fallback is the page's skeleton (its real header, a placeholder only where data
decides the words), around an async component that reads. There is no `loading.tsx`: one would
show its skeleton for every page below it. A page that only redirects needs no boundary.
`lib/console/loading-skeletons.test.ts` checks every page and fails on a `loading.tsx`.

A page that is not found, gated off or not allowed answers HTTP 200 with the not-found page and a
`noindex` tag, because the shell streams first. Do not split a route group out of `(console)` or
add a proxy only to get a real 404 or 307. Route handlers keep their real statuses. See
[ADR 0023](../../../docs/adr/0023-streamed-not-found.md).

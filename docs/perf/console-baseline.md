# Console performance baseline

Commit `e856f93a3623e35d851b639325dbbcff70ac3c94`, measured 2026-12-02 on a local production build (open-source composition).
10 runs per page after one warm-up; machine: Darwin 25.6.0 arm64, Apple M1 Pro x8, 16 GB, Node v25.9.0; load average at the end: 15.8 19.4 21.9.

Produced by `pnpm perf:seed && pnpm perf:baseline` (`web/scripts/perf/`). Compare a branch with
`pnpm perf:compare <base> <head>`. Timings are wall-clock on one machine: compare runs taken on
the same machine, not numbers from different ones.

## Page timings

TTFB: the response headers. Shell: the console shell's HTML (`id="main-content"`). Stream end:
the last streamed section. HTML: the page's size as sent.

| Page | TTFB median | TTFB p90 | Shell median | Shell p90 | Stream end median | Stream end p90 | HTML |
|---|---:|---:|---:|---:|---:|---:|---:|
| Overview | 9 ms | 17 ms | 18 ms | 26 ms | 114 ms | 188 ms | 171 kB |
| Dashboard | 6 ms | 9 ms | 12 ms | 15 ms | 54 ms | 92 ms | 155 kB |
| Traces | 6 ms | 8 ms | 10 ms | 13 ms | 64 ms | 77 ms | 238 kB |
| Agent health | 6 ms | 8 ms | 13 ms | 18 ms | 36 ms | 47 ms | 181 kB |

## Server spans

Median of each timing span (`lib/contracts/timing-spans.ts`) the server printed while it served
the page's runs, warm-up included; Count is how many times it ran.

| Page | Span | Median | Count |
|---|---|---:|---:|
| Overview | `overview.load` | 97 ms | 11 |
| Overview | `console.scope` | 5 ms | 11 |
| Overview | `overview.layout` | 4 ms | 11 |
| Overview | `console.session` | 0 ms | 11 |
| Overview | `flag.enabled` | 0 ms | 77 |
| Overview | `overview.agent` | 0 ms | 11 |
| Overview | `flag.organizations` | 0 ms | 33 |
| Dashboard | `dashboard.widgets` | 37 ms | 11 |
| Dashboard | `dashboard.form` | 29 ms | 11 |
| Dashboard | `dashboard.read` | 4 ms | 11 |
| Dashboard | `console.scope` | 2 ms | 11 |
| Dashboard | `console.session` | 0 ms | 11 |
| Dashboard | `flag.enabled` | 0 ms | 44 |
| Dashboard | `flag.organizations` | 0 ms | 33 |
| Traces | `traces.sessions` | 48 ms | 11 |
| Traces | `traces.facets` | 9 ms | 11 |
| Traces | `console.scope` | 3 ms | 11 |
| Traces | `console.session` | 0 ms | 11 |
| Traces | `flag.enabled` | 0 ms | 44 |
| Traces | `flag.organizations` | 0 ms | 33 |
| Agent health | `health.fixes` | 25 ms | 11 |
| Agent health | `health.tasks` | 23 ms | 11 |
| Agent health | `health.model` | 12 ms | 11 |
| Agent health | `console.scope` | 3 ms | 11 |
| Agent health | `console.session` | 0 ms | 11 |
| Agent health | `flag.enabled` | 0 ms | 55 |
| Agent health | `flag.organizations` | 0 ms | 33 |
| Agent health | `health.flag` | 0 ms | 11 |
| Agent health | `health.state` | 0 ms | 11 |

## First-load JavaScript

From `pnpm perf:analyze` (Turbopack's analyzer) at `e856f93a3623`, open-source composition: the client chunks the route loads before it is interactive.

| Page | Route | First-load JS (gzip) | JS (raw) | JS files | CSS (gzip) |
|---|---|---:|---:|---:|---:|
| overview | `/project/[projectId]` | 677.3 kB | 1755.3 kB | 37 | 29.1 kB |
| dashboard | `/project/[projectId]/dashboards/[dashboardId]` | 727.9 kB | 1860.9 kB | 40 | 29.1 kB |
| traces | `/project/[projectId]/traces` | 481.4 kB | 1168.7 kB | 32 | 29.1 kB |
| agent-health | `/project/[projectId]/health` | 463.3 kB | 1121.9 kB | 29 | 29.1 kB |

- Heaviest in overview: next 316.9 kB, @base-ui/react 93.2 kB, zod 35.6 kB, lucide-react 20.3 kB, fflate 9.7 kB, tailwind-merge 8.9 kB, @base-ui/utils 8.3 kB, web/src/components/console/intent-map/ToolNetwork.tsx 6.1 kB
- Heaviest in dashboard: next 316.9 kB, @base-ui/react 113.2 kB, zod 35.6 kB, lucide-react 20.8 kB, fflate 9.7 kB, tailwind-merge 8.9 kB, @base-ui/utils 8.8 kB, web/src/components/console/intent-map/ToolNetwork.tsx 6.1 kB
- Heaviest in traces: next 179.1 kB, @base-ui/react 113.2 kB, zod 35.6 kB, lucide-react 15.7 kB, fflate 9.7 kB, tailwind-merge 8.9 kB, @base-ui/utils 8.8 kB, web/src/components/console/session-chat/SessionChatView.tsx 4.2 kB
- Heaviest in agent-health: next 179.1 kB, @base-ui/react 93.2 kB, zod 35.6 kB, lucide-react 22.1 kB, tailwind-merge 8.9 kB, @base-ui/utils 8.3 kB, @floating-ui/core 4.0 kB, web/src/components/console/agent/NeedsYouCards.tsx 3.7 kB

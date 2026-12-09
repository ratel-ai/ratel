# Console performance baseline

Overview, a dashboard, Traces and Agent health on a local production build, against the database of
`pnpm perf:seed`. Produced by `pnpm perf:baseline` (`web/scripts/perf/`): the Cloud edition
with ratel-platform checked out at `ee/src`, and `--oss` for the open-source edition. Compare a
branch with `pnpm perf:compare <base> <head>`. Timings are wall-clock on one machine: compare runs
taken on the same machine, not numbers from different ones.

## Cloud edition

<!-- perf:baseline cloud -->

At ratel `29bb3d5c6f7676daa26b4a93de1daf0b0267e5ff` and ratel-platform `ee721a6893c64f1978971e076ba23a18fb3fa28a`, measured 2026-12-02.
10 runs per page after one warm-up; machine: Darwin 25.6.0 arm64, Apple M1 Pro x8, 16 GB, Node v25.9.0; load average at the end: 26.2 32.3 40.1.

### Page timings

TTFB: the response headers. Shell: the console shell's HTML (`id="main-content"`). Stream end:
the last streamed section. HTML: the page's size as sent.

| Page | TTFB median | TTFB p90 | Shell median | Shell p90 | Stream end median | Stream end p90 | HTML |
|---|---:|---:|---:|---:|---:|---:|---:|
| Overview | 8 ms | 10 ms | 17 ms | 24 ms | 50 ms | 56 ms | 191 kB |
| Dashboard | 6 ms | 7 ms | 19 ms | 24 ms | 50 ms | 61 ms | 173 kB |
| Traces | 6 ms | 7 ms | 14 ms | 15 ms | 75 ms | 77 ms | 255 kB |
| Agent health | 6 ms | 6 ms | 15 ms | 17 ms | 33 ms | 37 ms | 199 kB |

### Server spans

Median of each timing span (`lib/contracts/timing-spans.ts`) the server printed while it served
the page's runs, warm-up included. Count is how many times it ran, Per load how many times a
page load ran it.

| Page | Span | Median | Count | Per load |
|---|---|---:|---:|---:|
| Overview | `overview.load` | 29 ms | 11 | 1 |
| Overview | `console.scope` | 7 ms | 11 | 1 |
| Overview | `ee.session` | 6 ms | 11 | 1 |
| Overview | `console.session` | 6 ms | 11 | 1 |
| Overview | `overview.layout` | 4 ms | 11 | 1 |
| Overview | `ee.platform_admin` | 0 ms | 11 | 1 |
| Overview | `ee.gate.launch_access` | 0 ms | 11 | 1 |
| Overview | `overview.agent` | 0 ms | 11 | 1 |
| Overview | `ee.gate.auth` | 0 ms | 11 | 1 |
| Overview | `flag.enabled` | 0 ms | 77 | 7 |
| Overview | `flag.organizations` | 0 ms | 33 | 3 |
| Overview | `ee.nav.hidden` | 0 ms | 11 | 1 |
| Dashboard | `dashboard.widgets` | 32 ms | 11 | 1 |
| Dashboard | `dashboard.form` | 21 ms | 11 | 1 |
| Dashboard | `console.scope` | 6 ms | 11 | 1 |
| Dashboard | `ee.session` | 5 ms | 11 | 1 |
| Dashboard | `console.session` | 5 ms | 11 | 1 |
| Dashboard | `dashboard.read` | 3 ms | 11 | 1 |
| Dashboard | `ee.platform_admin` | 0 ms | 11 | 1 |
| Dashboard | `ee.gate.launch_access` | 0 ms | 11 | 1 |
| Dashboard | `ee.gate.auth` | 0 ms | 11 | 1 |
| Dashboard | `flag.enabled` | 0 ms | 44 | 4 |
| Dashboard | `flag.organizations` | 0 ms | 33 | 3 |
| Dashboard | `ee.nav.hidden` | 0 ms | 11 | 1 |
| Traces | `traces.sessions` | 54 ms | 11 | 1 |
| Traces | `traces.facets` | 7 ms | 11 | 1 |
| Traces | `console.scope` | 6 ms | 11 | 1 |
| Traces | `ee.session` | 5 ms | 11 | 1 |
| Traces | `console.session` | 4 ms | 11 | 1 |
| Traces | `ee.platform_admin` | 0 ms | 11 | 1 |
| Traces | `ee.gate.launch_access` | 0 ms | 11 | 1 |
| Traces | `ee.gate.auth` | 0 ms | 11 | 1 |
| Traces | `flag.enabled` | 0 ms | 44 | 4 |
| Traces | `flag.organizations` | 0 ms | 33 | 3 |
| Traces | `ee.nav.hidden` | 0 ms | 11 | 1 |
| Agent health | `health.tasks` | 18 ms | 11 | 1 |
| Agent health | `health.fixes` | 17 ms | 11 | 1 |
| Agent health | `health.model` | 9 ms | 11 | 1 |
| Agent health | `console.scope` | 6 ms | 11 | 1 |
| Agent health | `ee.session` | 5 ms | 11 | 1 |
| Agent health | `console.session` | 5 ms | 11 | 1 |
| Agent health | `ee.platform_admin` | 0 ms | 11 | 1 |
| Agent health | `ee.gate.launch_access` | 0 ms | 11 | 1 |
| Agent health | `ee.gate.auth` | 0 ms | 11 | 1 |
| Agent health | `flag.enabled` | 0 ms | 55 | 5 |
| Agent health | `flag.organizations` | 0 ms | 33 | 3 |
| Agent health | `ee.nav.hidden` | 0 ms | 11 | 1 |
| Agent health | `health.flag` | 0 ms | 11 | 1 |
| Agent health | `health.state` | 0 ms | 11 | 1 |

### First-load JavaScript

From `pnpm perf:analyze` (Turbopack's analyzer) at `29bb3d5c6f76`, cloud composition: the client chunks the route loads before it is interactive.

| Page | Route | First-load JS (gzip) | JS (raw) | JS files | CSS (gzip) |
|---|---|---:|---:|---:|---:|
| overview | `/project/[projectId]` | 962.9 kB | 2536.5 kB | 42 | 32.3 kB |
| dashboard | `/project/[projectId]/dashboards/[dashboardId]` | 992.5 kB | 2601.0 kB | 44 | 32.3 kB |
| traces | `/project/[projectId]/traces` | 747.0 kB | 1910.0 kB | 36 | 32.3 kB |
| agent-health | `/project/[projectId]/health` | 748.8 kB | 1902.3 kB | 35 | 32.3 kB |

- Heaviest in overview: next 309.4 kB, posthog-js 122.0 kB, @base-ui/react 113.2 kB, zod 35.6 kB, @clerk/shared 24.8 kB, lucide-react 24.8 kB, ogl 16.2 kB, @clerk/react 16.2 kB
- Heaviest in dashboard: next 309.4 kB, posthog-js 122.0 kB, @base-ui/react 113.2 kB, zod 35.6 kB, lucide-react 25.2 kB, @clerk/shared 24.8 kB, ogl 16.2 kB, @clerk/react 16.2 kB
- Heaviest in traces: next 171.6 kB, posthog-js 122.0 kB, @base-ui/react 113.2 kB, zod 35.6 kB, @clerk/shared 24.8 kB, lucide-react 21.1 kB, ogl 16.2 kB, @clerk/react 16.2 kB
- Heaviest in agent-health: next 171.6 kB, posthog-js 122.0 kB, @base-ui/react 113.2 kB, zod 35.6 kB, lucide-react 26.5 kB, @clerk/shared 24.8 kB, ogl 16.2 kB, @clerk/react 16.2 kB

<!-- /perf:baseline cloud -->

## Open-source edition

<!-- perf:baseline oss -->

Commit `e856f93a3623e35d851b639325dbbcff70ac3c94`, measured 2026-12-02.
10 runs per page after one warm-up; machine: Darwin 25.6.0 arm64, Apple M1 Pro x8, 16 GB, Node v25.9.0; load average at the end: 15.8 19.4 21.9.

### Page timings

TTFB: the response headers. Shell: the console shell's HTML (`id="main-content"`). Stream end:
the last streamed section. HTML: the page's size as sent.

| Page | TTFB median | TTFB p90 | Shell median | Shell p90 | Stream end median | Stream end p90 | HTML |
|---|---:|---:|---:|---:|---:|---:|---:|
| Overview | 9 ms | 17 ms | 18 ms | 26 ms | 114 ms | 188 ms | 171 kB |
| Dashboard | 6 ms | 9 ms | 12 ms | 15 ms | 54 ms | 92 ms | 155 kB |
| Traces | 6 ms | 8 ms | 10 ms | 13 ms | 64 ms | 77 ms | 238 kB |
| Agent health | 6 ms | 8 ms | 13 ms | 18 ms | 36 ms | 47 ms | 181 kB |

### Server spans

Median of each timing span (`lib/contracts/timing-spans.ts`) the server printed while it served
the page's runs, warm-up included. Count is how many times it ran, Per load how many times a
page load ran it.

| Page | Span | Median | Count | Per load |
|---|---|---:|---:|---:|
| Overview | `overview.load` | 97 ms | 11 | 1 |
| Overview | `console.scope` | 5 ms | 11 | 1 |
| Overview | `overview.layout` | 4 ms | 11 | 1 |
| Overview | `console.session` | 0 ms | 11 | 1 |
| Overview | `flag.enabled` | 0 ms | 77 | 7 |
| Overview | `overview.agent` | 0 ms | 11 | 1 |
| Overview | `flag.organizations` | 0 ms | 33 | 3 |
| Dashboard | `dashboard.widgets` | 37 ms | 11 | 1 |
| Dashboard | `dashboard.form` | 29 ms | 11 | 1 |
| Dashboard | `dashboard.read` | 4 ms | 11 | 1 |
| Dashboard | `console.scope` | 2 ms | 11 | 1 |
| Dashboard | `console.session` | 0 ms | 11 | 1 |
| Dashboard | `flag.enabled` | 0 ms | 44 | 4 |
| Dashboard | `flag.organizations` | 0 ms | 33 | 3 |
| Traces | `traces.sessions` | 48 ms | 11 | 1 |
| Traces | `traces.facets` | 9 ms | 11 | 1 |
| Traces | `console.scope` | 3 ms | 11 | 1 |
| Traces | `console.session` | 0 ms | 11 | 1 |
| Traces | `flag.enabled` | 0 ms | 44 | 4 |
| Traces | `flag.organizations` | 0 ms | 33 | 3 |
| Agent health | `health.fixes` | 25 ms | 11 | 1 |
| Agent health | `health.tasks` | 23 ms | 11 | 1 |
| Agent health | `health.model` | 12 ms | 11 | 1 |
| Agent health | `console.scope` | 3 ms | 11 | 1 |
| Agent health | `console.session` | 0 ms | 11 | 1 |
| Agent health | `flag.enabled` | 0 ms | 55 | 5 |
| Agent health | `flag.organizations` | 0 ms | 33 | 3 |
| Agent health | `health.flag` | 0 ms | 11 | 1 |
| Agent health | `health.state` | 0 ms | 11 | 1 |

### First-load JavaScript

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

<!-- /perf:baseline oss -->

## Staging

The same four pages on https://staging.app.ratel.sh, timed from a laptop in Italy with a signed-in
session: 10 runs per page after one warm-up, the same TTFB, shell and stream-end points as above
(`web/scripts/perf/measure.mjs`). Measured 2026-12-09 around one deploy of the plan pair. Staging
has no `[perf]` span output, and no Datadog APM durations were taken.

| Run | When (UTC) | ratel | ratel-platform | Tasks |
|---|---|---|---|---|
| Main, before the deploy | 14:44 | `6e6a7c3115a786778e308b81f2954418bf3ff0f2` | `76fb3ee9ea7a79654694478c7f878b7d82f06df0` | running since 2026-12-08 22:17 |
| Plan pair, first run | 15:55 | `bde5d1126929ef60b60937dbcd4a4638cccf73ac` | `c1e1a46febcf3853e840ac29ed244d7ec8b0dbea` | started at 15:50 |
| Plan pair, second run | 15:57 | same | same | same |
| Main, after the rollback | 16:14 | `6e6a7c3115a786778e308b81f2954418bf3ff0f2` | `76fb3ee9ea7a79654694478c7f878b7d82f06df0` | started at 16:02 |

The plan pair was deployed by `deploy-staging.yml` (run 48327934182). Staging went back to main's
image (`pf-76fb3ee9ea7a-6e6a7c3115a7`) through `rollback.yml` (run 48343292409). A main/main dispatch
would not build: ratel-platform main needs `tldts` from ratel #644, which is not on main yet.

### Plan pair against main, both on new tasks

Median, with the p90 in brackets.

| Page | Measure | Main (16:14) | Plan pair (15:57) | Change |
|---|---|---:|---:|---:|
| Overview | TTFB | 201 ms (279 ms) | 178 ms (252 ms) | -23 ms (-11%) |
| Overview | Shell | 532 ms (1081 ms) | 507 ms (686 ms) | -25 ms (-5%) |
| Overview | Stream end | 811 ms (1282 ms) | 782 ms (1134 ms) | -29 ms (-4%) |
| Overview | HTML | 219 kB | 249 kB | +30 kB |
| Dashboard | TTFB | 192 ms (243 ms) | 193 ms (213 ms) | +1 ms (+1%) |
| Dashboard | Shell | 608 ms (875 ms) | 727 ms (952 ms) | +119 ms (+20%) |
| Dashboard | Stream end | 1208 ms (2315 ms) | 909 ms (1365 ms) | -298 ms (-25%) |
| Dashboard | HTML | 203 kB | 225 kB | +22 kB |
| Traces | TTFB | 200 ms (255 ms) | 170 ms (227 ms) | -30 ms (-15%) |
| Traces | Shell | 456 ms (531 ms) | 470 ms (710 ms) | +14 ms (+3%) |
| Traces | Stream end | 661 ms (778 ms) | 638 ms (944 ms) | -23 ms (-3%) |
| Traces | HTML | 273 kB | 308 kB | +35 kB |
| Agent health | TTFB | 207 ms (255 ms) | 189 ms (209 ms) | -17 ms (-8%) |
| Agent health | Shell | 607 ms (693 ms) | 534 ms (646 ms) | -73 ms (-12%) |
| Agent health | Stream end | 645 ms (789 ms) | 616 ms (684 ms) | -30 ms (-5%) |
| Agent health | HTML | 183 kB | 204 kB | +21 kB |

On new tasks every request took about 185 ms to its first byte, a page or not: `/api/health`
187 ms and a 404 (`/favicon.ico`) 185 ms on main at 16:12, 253 ms and 173 ms on the plan pair at
15:58. That time is in each TTFB above and is most of the difference to the local build. The ALB
alone answered in about 30 ms after TLS.

### Main before the deploy (14:44)

On tasks that had run since the evening before. Their TTFB was about 65 ms, so these numbers do not
compare with the runs on new tasks.

| Page | TTFB median | TTFB p90 | Shell median | Shell p90 | Stream end median | Stream end p90 | HTML |
|---|---:|---:|---:|---:|---:|---:|---:|
| Overview | 69 ms | 114 ms | 426 ms | 1213 ms | 775 ms | 1930 ms | 219 kB |
| Dashboard | 61 ms | 214 ms | 651 ms | 1108 ms | 1039 ms | 2157 ms | 202 kB |
| Traces | 64 ms | 150 ms | 382 ms | 504 ms | 583 ms | 869 ms | 273 kB |
| Agent health | 65 ms | 142 ms | 406 ms | 550 ms | 474 ms | 679 ms | 183 kB |

### Plan pair, first run (15:55)

Five minutes after its rollout.

| Page | TTFB median | TTFB p90 | Shell median | Shell p90 | Stream end median | Stream end p90 | HTML |
|---|---:|---:|---:|---:|---:|---:|---:|
| Overview | 243 ms | 271 ms | 628 ms | 1230 ms | 1015 ms | 1844 ms | 249 kB |
| Dashboard | 203 ms | 313 ms | 700 ms | 836 ms | 1006 ms | 1219 ms | 225 kB |
| Traces | 190 ms | 363 ms | 489 ms | 649 ms | 669 ms | 885 ms | 308 kB |
| Agent health | 198 ms | 514 ms | 657 ms | 995 ms | 778 ms | 1047 ms | 204 kB |

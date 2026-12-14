# Console performance

How the console's pages are timed, the same way on every pull request, and the recorded baseline of
main ([`console-baseline.md`](console-baseline.md)). The scripts are in `web/scripts/perf/`; run them
from the repository root (or with `--filter @ratel/platform`).

## Commands

```sh
docker compose up db             # or any local Postgres in web/.env.local's DATABASE_URL
pnpm perf:seed                   # the database ratel_perf: the sample project and a dashboard
pnpm perf:seed --cloud           # the same in the Cloud edition's dev user's organization
pnpm perf:baseline               # build, time the four pages, write docs/perf/console-baseline.md
pnpm perf:baseline --oss         # the same for the open-source edition
pnpm perf:compare main HEAD      # the same on two refs, as a table for a pull request's body
pnpm perf:analyze                # first-load JavaScript of the four pages
```

`perf:seed` creates the database `ratel_perf` on the server of `DATABASE_URL` (or uses
`PERF_DATABASE_URL`), migrates it and seeds the sample project (Site Copilot, 400
turns) in the open-source operator's organization, drains its jobs so Agent health has a reading,
and adds a dashboard of eight widgets from the Cost template. A rerun replaces the project. The ids
go to `web/.perf/seed.json`. `--cloud` seeds the same into the organization of the Cloud edition's
`DEV_AUTH_BYPASS` user, whose ids go under `cloud` in that file. That user exists once the Cloud
edition has served the database a page (see [Spans in development](#spans-in-development)).
`--project <id>` only adds the dashboard to a project that exists.

`perf:baseline` builds `web/` as `pnpm build` does and starts it with `next start` on port 3210
(`PERF_PORT`), against `ratel_perf`, with the cron ticks off and `RATEL_PERF_LOG=1`. With
ratel-platform checked out at `ee/src` it measures the Cloud edition: it applies ratel-platform's
migrations to `ratel_perf`, runs with `PERF_COMPOSITION=cloud` and the `DEV_AUTH_BYPASS` session of
`web/.env.local`, and opens the project of `perf:seed --cloud`. `--oss`, or no `ee/src`, measures
the open-source edition. It asks each page once to warm up, then 10 times (`--runs`), and runs
`perf:analyze`. `--no-build` reuses the last build, `--no-analyze` skips the analyzer, and
`--no-write` prints without touching the Markdown. `console-baseline.md` has a section per
edition: a run replaces its own and keeps the other. Everything it measured is in
`web/.perf/baseline-<edition>.json`. Its "Staging" section, after both editions, records runs on
staging.app.ratel.sh around one deploy; `perf:baseline` keeps it as it is.

`perf:baseline` and `perf:compare` refuse a perf database that is not on this machine, as
`perf:seed` does.

`perf:compare <base> <head>` checks each ref out in a worktree under
`web/.perf/builds/<ratel sha>-<ratel-platform sha|oss>/`, installs and builds it, then times both
on the same port and database, one after the other. It measures the Cloud edition by default: each worktree gets a worktree of
ratel-platform at `ee/src`, linked with `scripts/link-ee.mjs`, whose own migrations are applied to
the perf database, and the server signs in with the `DEV_AUTH_BYPASS` session of `web/.env.local`.
The ratel-platform ref is `--ee-ref <ref>` (once for both, or twice: base, then head), else the
branch of the same name in ratel-platform, else its `origin/main` (then `main`). `--oss` measures the open-source
edition, without `ee/src`. The table has, per page, the median TTFB, shell and stream end, the
median of each timing span the server printed, and how many times each lookup (`flag.enabled`,
`flag.organizations`, the session) ran per page load. `--rounds 2` alternates the refs,
`--analyze` adds first-load JS (about five minutes a ref) and `--out <file>` keeps the table.
The builds are kept: a later run with the same pair of commits reuses one and prints
`perf: reusing the build of …`, and its `--analyze` reuses that build's analysis. `perf:baseline`
on a clean checkout uses the same kept builds. `--rebuild` builds again. At most three builds stay;
the least recently used go first, and a build that fails is removed. These builds set
`RATEL_PERF_BUILD=1`, which skips Next's type check (`web/next.config.ts`); `pnpm typecheck` and CI
check the same code. A ref from before that switch gets it added to its worktree's
`next.config.ts`.

## The pages

| Page | Route |
|---|---|
| Overview | `/project/[projectId]` |
| Dashboard | `/project/[projectId]/dashboards/[dashboardId]` |
| Traces | `/project/[projectId]/traces` |
| Agent health | `/project/[projectId]/health` |

## What is measured

Each run is one GET of the page's HTML, as a browser's navigation asks for it:

- **TTFB**: the response headers arrived. Next sends them with its first flush.
- **Shell**: the console shell's HTML (`id="main-content"`, from `AppFrame`) arrived. Until then the
  person sees nothing of the console.
- **Stream end**: the last streamed section arrived.

Each is reported as the median and the p90 of the runs. The server's timing spans
(`web/src/lib/contracts/timing-spans.ts`) print one `[perf] <name> <ms> ms` line each, and the
baseline reports their medians per page: where the time before and while the page streams goes.
`next dev` prints the same lines, and on a deployment the spans reach APM with the server traces.

**First-load JS** comes from Turbopack's analyzer (`next analyze --output`): the gzipped client
chunks of the route's non-async chunk groups, which is what the browser loads before the page is
interactive, and the modules that weigh most in them.

Timings are wall-clock on one machine and move with its load (the baseline records the load
average). Compare runs taken on the same machine, and prefer `perf:compare` to comparing a number
with the recorded baseline. Stream end moves most: on a busy machine two runs of the same code
differ by a third, so read a change there with `--rounds 2` and `--runs 20` before trusting it.

## Spans in development

`next dev` prints a `[perf]` line for each span as it ends (`RATEL_PERF_LOG=0` turns them off).
For the edition's spans too (`ee.gate.*`, `ee.session`, `ee.nav.hidden`, `ee.platform_admin`), run
the Cloud edition (ee/src checked out, `RATEL_COMPOSITION=cloud`, `DEV_AUTH_BYPASS=1`) against a
database that has its tables: for `ratel_perf`, apply them once with
`DATABASE_URL=… npx tsx src/src/db/migrate-cli.ts` in `ee/`, open the console once (it makes the
dev user), then run `pnpm perf:seed --cloud` for the dev user's sample project.

## Another target

The same script times a deployment (staging), with its address and session as parameters from the
environment, never committed:

```sh
PERF_BASE_URL=https://… PERF_COOKIE='…' PERF_PROJECT_ID=… PERF_DASHBOARD_ID=… \
  pnpm perf:baseline --no-write
```

A deployment prints no `[perf]` lines to this machine: its spans are in APM.

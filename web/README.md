# `src` — Ratel Platform (`@ratel/platform`)

The platform application: the console, the ingest and catalog APIs, the background jobs and the
intelligence that reads them. One Next.js app, two editions
([ADR-0003](../docs/adr/0003-two-editions-one-application.md),
[ADR-0004](../docs/adr/0004-layered-core-and-module-ownership.md)):

- **Ratel OSS** (`RATEL_COMPOSITION=oss`, the default): what this repository builds on its own.
  Needs a Postgres `DATABASE_URL` and nothing else; model keys are optional.
- **Ratel, Cloud edition** (`RATEL_COMPOSITION=cloud`): the same tree plus the modules of an edition
  folder, which `RATEL_EDITION_DIR` names at build time
  ([ADR-0022](../docs/adr/0022-edition-folder.md); the folder's contract is in
  [`src/lib/composition/README.md`](src/lib/composition/README.md)). Not built here.

## Layout

```
src/              the app's code (Next.js src folder)
  app/            routes: the console pages (Overview, Agent health, Traces, Catalog, Intents, Quality and its calibration pages, Settings), the first-project flow at /onboarding (outside the shell; where a fresh install lands), the old-address redirects (/dashboard, /traces, /explore, /experiments, /settings and /project/_ to the session organization's project; inside a project, the pages the redesign folded into others), the printable Agent health and Quality reports under (report)/, the public pages of an Agent health share link under share/ (the read-only page at /share/health/<token> under its share bar, and its printable /report: a 404 unless the edition supplies share links), the /api/* handlers (ingest, catalogs, the MCP server at /api/mcp, the project-key job status at /api/v1/jobs/[id], the retired 410 prefixes), (ee)/ stubs, placed from the edition folder (gitignored)
  components/     React components; the design system lives in packages/design-system
  lib/            the core, in layers (see src/lib/README.md)
  config.ts       every setting and feature flag, read once (zfig): env, a JSON file, or both
  config-defaults.ts  every setting's default; also the browser's config (`@/config` in browser bundles)
  instrumentation.ts, proxy.ts (Cloud, copied from the edition folder)  Next.js hooks; they sit beside app/
public/           static files
scripts/          dev, seed, migration and build scripts
Dockerfile        targets `oss` and `cloud`; build context is the repository root
next.config.ts    Cache Components (Partial Prefetching off), the edition folder (the #ee-composition alias, the build root, the TypeScript project), the browser's `@/config`, /v1 and /v2 rewrites, the default security headers (no page can be framed; set HSTS where you terminate TLS), standalone output
config.example.json  a sample config file (see Configuration)
```

## Pages under Cache Components

`next.config.ts` turns on Cache Components, with Partial Prefetching off. A link prefetches one
App Shell per route: what a page renders before its first read of request data. For a new page, layout or
route handler:

- Export no `dynamic`, `runtime`, `revalidate` or `fetchCache`: the build rejects them, and
  `src/app/cache-components.test.ts` fails on them (in `ee/src` too). Node is the runtime.
- Read request data (cookies, headers, the session, `dbConfigured()`, runtime config) inside a
  `<Suspense>` whose fallback renders without reads. Every console page renders its own skeleton
  that way, so a click shows its header at once; there is no `loading.tsx`.
- A page or layout that still exports `instant = false` is not converted yet: Next skips its
  instant-navigation check. Remove the export once the page reads request data inside `<Suspense>`.
- `notFound()` and `redirect()` at request time answer HTTP 200: the not-found page with a
  `noindex` robots tag, or a redirect in the browser. An unknown report or share link and a
  signed-in `/` answer this way, and that is accepted ([ADR 0023](../docs/adr/0023-streamed-not-found.md)).
  `src/app/streamed-status.test.ts` checks the tags Next writes.
- A console page goes under `app/(console)`, which renders the console shell once. A gated area
  is a nested route group there, such as `(evals-gate)`, `(sandbox-gate)` or `(repositories-gate)`,
  whose layout calls `notFound()` when its flag is off. No other layout renders `ConsoleLayout` or
  `ConsoleFrame`: a second copy remounts the shell on each navigation in or out of it, so the
  shell skeleton shows and the sidebar loses its scroll. `src/lib/console/wiring.test.ts` checks it.
- A GET route handler that reads nothing from the request is prerendered at build: await
  `requestRead()` (`src/lib/contracts/request-read.ts`) first when it must answer per request, as
  `/api/health` does.

## Commands

```sh
pnpm --filter @ratel/platform dev          # http://localhost:3000, OSS edition
pnpm --filter @ratel/platform build
pnpm --filter @ratel/platform typecheck
pnpm --filter @ratel/platform lint         # biome
pnpm --filter @ratel/platform test         # node:test; integration tests run on an embedded Postgres (pglite)
TEST_CONCURRENCY=8 pnpm --filter @ratel/platform test  # test files run in parallel; default 4 so parallel runs don't overload a laptop
pnpm --filter @ratel/platform seed         # Site Copilot OTLP + catalog into the local database
pnpm --filter @ratel/platform seed:quality # Quality: its searches, answer key, runs and rewrites (needs the seed above)
pnpm --filter @ratel/platform load-test:ingest -- --mode queued  # ADR-0009's load test, local database only
pnpm check:boundary && pnpm check:layers   # from the repository root: the structural rules
```

### Performance

```sh
pnpm perf:seed               # a local database, ratel_perf, with the sample project and a dashboard
pnpm perf:seed --cloud       # the same in the Cloud edition dev user's organization
pnpm perf:baseline           # time Overview, a dashboard, Traces and Agent health on a production build (Cloud with ee/src; --oss)
pnpm perf:compare main HEAD  # the same on two refs (Cloud edition; --oss for open source), as a table for a pull request
pnpm perf:compare main HEAD --rebuild  # the same, with both refs built again
pnpm perf:analyze            # first-load JS (gzip) of the same four pages
pnpm perf:analyze --reuse    # the same from the last analysis, without compiling again
```

How they measure, and main's recorded baseline: [`docs/perf/`](../docs/perf/README.md).
`perf:compare` builds each ref in a git worktree under `.perf/builds/<ratel sha>-<ratel-platform sha|oss>`
and keeps it. A later run that asks for the same pair of commits reuses that build and prints
`perf: reusing the build of …`. `perf:baseline` on a clean checkout does the same with the
checked-out commit. `--rebuild` builds again. The scripts keep at most three builds and remove the
least recently used. Their builds set `RATEL_PERF_BUILD=1`, which skips Next's type check
(`next.config.ts`): `pnpm typecheck` checks the same code, and every other build still checks types.
`perf:analyze` runs Turbopack's bundle analyzer (`next analyze --output`), which compiles its own
production bundle under `.next/diagnostics/analyze` and leaves `next build` and `next.config.ts`
as they are. For each baseline page it counts the client chunks of the route's non-async chunk
groups (what the browser loads before the page is interactive), prints a table and the modules that
weigh most, and writes `.perf/analyze.json` with the commit it measured. `next analyze` without
`--output` opens the analyzer's own view. The scripts are in `scripts/perf/`. The server marks each
step of these pages with a timing span (`src/lib/contracts/timing-spans.ts`), and `next dev` prints one
`[perf]` line per span.

Local development uses Postgres from the root `docker-compose.yml`. From the repository root, with Node 24+, pnpm 10.28+ and Docker:

```sh
pnpm install
docker compose up db                       # Postgres 16 on localhost:5432
cp web/.env.example web/.env.local
pnpm --filter @ratel/platform dev          # http://localhost:3000; migrates on boot, then serves
docker compose -f docker-compose.yml -f docker-compose.build.yml up --build  # or the whole OSS edition in containers, http://localhost:3000
```

## Configuration

Every setting and feature flag is read through one module, [`src/config.ts`](src/config.ts): the
schema, each setting's environment variable and its parsing rule. A setting comes from the
environment, from a JSON config file, or from both:

- **Environment**: the variables in [`.env.example`](.env.example) (`.env.local` in development, the
  container's environment in a deployment).
- **File**: `CONFIG_PATH=/path/to/config.json`. Its shape is the schema's nested keys, for example
  `{ "database": { "url": "postgres://…" }, "flags": { "evalGate": true } }`;
  [`config.example.json`](config.example.json) shows a few.
- **Both**: each setting is taken from the first source that sets it: **env > file > default**. A
  blank env value counts as unset.

An invalid value stops the process at boot with a `ConfigError` that names the key and its
environment variable; so does a `CONFIG_PATH` that names no file. Code reads `getConfig()`; tests and
scripts build one with `resolveConfig({ env, configPath })`. Only `NODE_ENV`, the `NEXT_*` variables
Next reads, `next.config.ts`'s build-time variables and the variables a third-party SDK reads itself
stay outside it (listed at the top of `config.ts`).

[`docs/settings.md`](../docs/settings.md) lists every setting: its variable, its config key, its
default and the comment above it in `config.ts`. It is generated: after a change to `config.ts`, run
`pnpm settings:generate`; `src/config-reference.test.ts` fails until you do. A new
setting needs a comment there, unless it is a tuning threshold.

Feature flags have semantic keys (`evalGate`, `rankingCatalogDrift`, `mcpApps`, `agentsPages`,
`toolRunInsights`, `piiRedaction`, `evals`, `githubRepositories`, `agents`, `sentimentAnalysis`, `hallucinationDetection`,
`unifiedRunStatus`, `healthFixedWindow`, `toollessRunHealth`, `agentConfig`, `onboardingFlow`, `agentConnect`,
`overviewSetup`, `rqlClickhouse`, `rqlClickhouseShadow`,
`healthSessionIssues`, `provenFixes`, `sessionIssueWaits`, `sessionIssueCoverage`, `healthOneIssueList`, `sessionIssueJudge`, `issueArchive`, `sessionIssueReads`, `sessionIssueAgent`, `noAnswerTaskCompletion`): in the file
`flags.<key>`, in the environment `FF_EVAL_GATE`, `FF_RANKING_CATALOG_DRIFT`, `FF_MCP_APPS`,
`FF_AGENTS_PAGES`, `FF_TOOL_RUN_INSIGHTS`, `FF_PII_REDACTION`, `FF_EVALS`, `FF_GITHUB_REPOSITORIES`, `FF_AGENTS`,
`FF_SENTIMENT_ANALYSIS`, `FF_HALLUCINATION_DETECTION`, `FF_UNIFIED_RUN_STATUS`, `FF_HEALTH_FIXED_WINDOW`,
`FF_TOOLLESS_RUN_HEALTH`, `FF_AGENT_CONFIG`, `FF_ONBOARDING_FLOW`, `FF_AGENT_CONNECT`, `FF_OVERVIEW_SETUP`,
`FF_RQL_CLICKHOUSE`, `FF_RQL_CLICKHOUSE_SHADOW`,
`FF_HEALTH_SESSION_ISSUES`, `FF_PROVEN_FIXES`, `FF_SESSION_ISSUE_WAITS`, `FF_SESSION_ISSUE_COVERAGE`, `FF_HEALTH_ONE_ISSUE_LIST`, `FF_SESSION_ISSUE_JUDGE`, `FF_ISSUE_ARCHIVE`, `FF_SESSION_ISSUE_READS`, `FF_SESSION_ISSUE_AGENT` and `FF_NO_ANSWER_TASK_COMPLETION`. `onboardingFlow` gates the onboarding steps and their MCP
operations, and sends an empty organization to `/onboarding` instead of seeding the sample project.
`agentConnect` gates `ratel connect`: connect codes, the device flow, `/connect` and `GET /init.sh`.
`rqlClickhouse` runs RQL on ClickHouse and `rqlClickhouseShadow` compares the engines on a sample
(the RQL README, "Which engine runs a query"); both are off without `CLICKHOUSE_URL` and
`CLICKHOUSE_RQL_PASSWORD`. `overviewSetup` (with `agents`) takes the
chat out of the Overview: the page shows the agent's cards and no text box, an ask in the agent's HUD
comes back as cards or rearranges your own Overview (with Undo), Reply on a card makes a card that replaces it, and Accept applies the card as it
was read. `agentConfig` gates Prompts and Models in the
Catalog and the `GET /v1/agent-config` pull ([ADR-0019](../docs/adr/0019-prompts-and-models-in-the-catalog.md)).
`evals` gates Ratel
sandboxes and the evals on them together. `githubRepositories` gates linked GitHub repositories:
the commits `ratel push --ci` records, and the webhook with `GITHUB_WEBHOOK_SECRET`. `agents` gates
the Project Agent and the User Agent ([ADR-0016](../docs/adr/0016-agents-on-the-operations.md)). A flag
takes `true`, `1`, `false` or `0`; unset, it is not forced: an edition's `featureFlags` port
decides, and without one the open-source default of the table in the root README ("Features and
flags") applies, else off. `showsTurnOnState` lets the page of an opt-in feature left unset say what
to set (`FeatureOff`) in place of a 404.

One process does everything by default. `APP_ROLE=api` makes it only queue jobs and
`APP_ROLE=worker` makes it run them, which is how `docker-compose.yml` runs `web` and `worker`
([`lib/jobs/README.md`](src/lib/jobs/README.md)). With the experimental ingest queue
(`EXPERIMENTAL_INGEST_QUEUE=1`, [ADR-0009](../docs/adr/0009-queued-ingest.md)) two more roles
exist: `ingest` only queues ingest batches and never migrates, `persist` only persists them.

`BASE_URL` is where the console's SDK snippets point: this deployment's origin. The console adds
`/api/v1` when it builds API and ingest URLs. Every snippet passes that address to the Cloud SDK
explicitly rather than leaning on the SDK's hosted default
([`snippet-endpoints.test.ts`](src/lib/console/onboarding/snippet-endpoints.test.ts) checks). It defaults to `http://localhost:3000`; set it in
`.env.local`, or on the container, when the app runs anywhere else.

`RATEL_EXPERIMENTAL_FEATURES=1` (`experimentalFeatures`) turns on every core switch in the open-source
edition, 28 in all (`CORE_FLAGS` in `lib/contracts/feature-flags.ts`; `.env.example` explains each
`FF_*` variable): the eval gate, adaptive ranking's catalog drift, MCP Apps (the MCP server's
interactive `ui://` views, [`lib/mcp/apps`](src/lib/mcp/apps/README.md)), the Agents and MCP servers
pages, tool-run insights, sandboxes and evals, GitHub repositories, the Project Agent and the User
Agent ([`lib/agents`](src/lib/agents/README.md)), Sentiment analysis, Hallucination detection, the
unified run status, Agent health's fixed window and its runs with no tool call, Prompts and Models,
PII Redaction, the Overview's agent without a chat, Session issues and their
fixes, and, where ClickHouse is set up, RQL on
ClickHouse and its shadow comparison. `healthSessionIssues` gates Session issues (the page under Agent
health and its row on the Summary: what goes wrong inside sessions, read by rules over the
window's events on every load, with nothing stored and no model called; runs that ended without
an answer and without an error are read from the run alone, not from task completion;
`get_session_issues` over
MCP). `provenFixes` makes Fixes list only changes with proof (a drafted tool whose replay was
better and that resolves an open issue, and changes stated without the customer's code), over
the console and `list_fixes` / `get_fix` alike; with `healthSessionIssues` on as well, each
signal run stores the session issues (`trace_session_issues`), the ones that name a change are
fixes a person can dismiss, mark applied and reopen, an applied one is measured by the next
readings, the Session issues page links each issue to its fix, and the Overview leads with an
error burst of the last day; rules only, no model called. `sessionIssueWaits` makes Session
issues leave a tool that waits for a person or hands the work to a sub-agent out of "got worse
(slower)". `sessionIssueCoverage` makes Session issues show more, each at the tier its traces
hold: a tool that never works, failures that send no reason, runs cut at a time limit, a second
cause of runs without an answer, and repeats of a costly call. `healthOneIssueList` makes Agent
health show one issue list under the session issue groups: its own issues, the session issues that
have a proven fix, and (with their switches) what a model read and what Ratel's agent found. The
Session issues list page and the Overview's error burst are then gone; a session told around an
issue stays, as a fix's Panel links to it. `sessionIssueJudge` lets a model read the sessions of a
stored session issue, and checks the cause it names on the traces. `issueArchive` lets a person
archive an issue or a fix and put it back. `sessionIssueReads` lists what only reading a run can
find. `sessionIssueAgent` lets the Project Agent investigate the stored issues in place of the
judge's one call, only where `agents` is on. `noAnswerTaskCompletion` makes task completion read
a run that ended without an answer (`runEndedWithoutAnswer` in
`readings/trace-signals/signals/cut-off.ts`) as failed, where its rules alone call a run completed
when one of its tool calls worked.
Cloud ignores it and reads
each flag on its own. The eval gate's pages live in the
route group `app/(console)/(eval-gate)`, whose layout calls `notFound()` with the feature off. Evals and Datasets live in `(console)/(evals-gate)`, Sandboxes in
`(console)/(sandbox-gate)` and Settings › Repositories in `(console)/(repositories-gate)`, each
gated the same way under the console shell. Everything else is on for everyone, with no flag:
session replay (with What-if and the session chat), the redesigned trace views, raw OTLP capture,
Traces Sessions, adaptive labelling, the Health score and the quick and import first readings. The
session pages keep their route group `(session-replay)`, and `(stage-spine)` (Tasks and Ship) is on
for everyone.

`dev`, `build` and `typecheck` run `scripts/link-ee.mjs --auto` first. It reads the edition folder
from `RATEL_EDITION_DIR` (absolute, or relative to `web/`; unset, the legacy checkout at `ee/src`
when it is there). With an edition it installs the route stubs and the proxy, and removes them
otherwise. It also copies the edition's static files (`src/public/` of the folder) into `public/`,
git-ignored and listed in `.ee-public.json`, never replacing a file the app ships. The Tailwind
scan of the edition needs no step: `postcss-console-sources.cjs` names the folder for the console's
build of `globals.css`. They, and `test`, then build the MCP Apps views (`pnpm
mcp-apps:build`, which runs the [`@ratel/mcp-apps`](../mcp-apps/README.md) package's build into its
git-ignored `mcp-apps/dist/`). The app reads that output only, through the package's `VIEWS_PATH`
(`src/lib/mcp/apps/load.ts`); `pnpm mcp-apps:dev` serves the views with their fixtures at
`http://localhost:4180`.

The tests run with `--test-force-exit`, which can drop the end of a test file's report: its last tests
are then in no count, and the run is still green. CI preloads `scripts/report-before-exit.mjs` to
prevent that. With it, a test file that ends before all its tests report fails the run. To have the
same in a local run, set `NODE_OPTIONS=--import=$PWD/web/scripts/report-before-exit.mjs`. `test:ci`
loads it without that variable.

`pretest` runs before `test`. It applies the migrations to an embedded Postgres once and saves the
result in `ratel-test-db/` of the system's temporary directory. Each test process loads that file
once. The file name is a hash of the migrations, so a changed migration gives a
new file. One test file run alone needs no step: without the file, it runs the migrations and saves
it (`src/lib/platform/db/test-snapshot.ts`). The log has one `[test-db] ran …` line for each run of
the migrations.

`createMigratedPGlite()` gives each test an empty, migrated database. To load the file costs about
0.6 s, so a test gets the database of the test before it, after a reset
(`src/lib/platform/db/test-databases.ts`). The reset truncates the tables that have rows, and
restores the sequences and the session. It does not restore the schema. A test that changes the
schema, runs `analyze` or makes a temporary table opens its database with `createFreshPGlite()`
instead. When such a test does not, the next test still gets a new database, and the log has a
`[test-db] a test changed …` line.

### Test shards

CI runs the suite as `test:ci`, in ten shards (`TEST_SHARD=<index>/10`). The code is in
`scripts/test-shards/`. It reads the globs of the `test` script. `test` runs each file that matches.
`test:ci` leaves the files of the [nightly lane](#nightly-lane-and-coverage) out.

- **One process for the unit files.** The pure unit files of a shard run one after the other in one
  process. Each other file has its own process. `plan.mjs` has the rule. A file is isolated when it,
  or a module that it imports, can load the embedded Postgres or registers test hooks. A file is also
  isolated when it, or a test helper that it imports, imports a Node module that starts a server, a
  process or a thread. `isolated.json` lists the other isolated files, with the reason for each one.
- **A leak fails the run.** A unit file must leave the global state as it found it: the environment,
  the globals, Node's own modules, the process listeners, OpenTelemetry, the working directory and the
  open servers. If it does not, the run names the file and the state. Put the state back in the test,
  or add the file to `isolated.json`. The check does not see the state inside a module of this repo,
  for example a registry or a cache. Isolate a test that depends on the first load of a module, and a
  test with a time limit below about half a second: the memory of the other files slows it down.
- **Equal shards.** `timings.json` has the time of each file. The slowest file goes first, to the shard
  with the least time. A file without a time gets the median of its kind. `test:timings` writes the
  file from the logs of green CI runs. The hosted runners differ by up to half, so it finds the speed
  of each runner first. For that it needs runs from before and after a refresh. A shard cannot end
  before its longest file.
- **Time limits.** A case above 20 s or a file above 45 s fails the run. The log also counts what is
  above the target (2 s and 10 s). `budget.mjs` has the limits and the target. The limits are a third
  above the slowest case and file of ten runs, because the hosted runners differ. `slow-files.json`
  has the known slow files, with their own limits. An entry that ends with `*` is also for the parts
  that the file is split into.

```sh
pnpm --filter @ratel/platform exec tsx scripts/test-shards/run.mjs src/lib/x/new.test.ts  # check that a file can share a process
TEST_SHARD=2/10 pnpm --filter @ratel/platform exec tsx scripts/test-shards/run.mjs --list  # the files of a shard
pnpm --filter @ratel/platform test:timings <run id> <run id> <run id>  # new times, from green CI runs
```

### Nightly lane and coverage

`.github/workflows/nightly.yml` runs the whole suite each night: the files that `test:ci` runs, and the
files of the lane (`scripts/test-shards/nightly.json`). It has no time limits. An entry that names no
file fails each run, so remove the entry when you remove the file.

- **A failure opens an issue.** The issue is `Nightly tests fail`. It names each failed file, its cases
  and its suite. It also names a shard that did not finish. The next failures are comments on the same
  issue. Close it when the tests are fixed. A run on a branch opens no issue.
- **The coverage is an artifact.** Each run stores `coverage.md` (one row for each top-level folder of
  `src/lib`) and `coverage.json` (the lines of each file) for 90 days. The page of the run shows the
  same table.
- **What the figures count.** A line is covered when all the code on it ran. Comments and types are
  not counted. Compare the covered lines, not the percentage: a file that no test loads is in no
  report. A process that a test stops with a signal, or starts with its own environment, is not
  counted. The tests that need Kafka, ClickHouse or a real Postgres do not run here, so their code
  shows too low a figure. Two runs of the same code can differ by a few lines, for example when
  a module loads lazily.
- **Why not the coverage of Node.** tsx puts a module on a few long lines. Node then counts a line as
  covered when another line of the module ran. `coverage.mjs` reads the reports of V8 itself.

```sh
pnpm --filter @ratel/platform exec tsx scripts/test-shards/run.mjs src/lib/x/slow.test.ts  # run a file of the lane
gh workflow run nightly.yml --ref <branch>                 # the coverage of a branch
gh run download <run id> --name coverage --dir before      # the coverage of a run
node web/scripts/test-shards/coverage.mjs compare before/coverage.json after/coverage.json
```

## API keys and scopes

Every project API key carries scopes (`lib/platform/api-keys/scopes.ts`), one
per bearer surface, and every route checks its own. A key without the scope a route needs gets
`403` with a plain reason (`{"error":"forbidden","reason":"missing_scope","scope":"catalog:read",…}`),
never `401`. Settings › API keys offers Full access (stored as `*`; every key issued before scopes
existed is Full, migration `0037_api_key_scopes`), Read-only, Ingest only and Custom. An ingest-only
key starts with `rtl_pub_`: it can add telemetry to its own project and nothing else, so it is the one
key safe to ship inside an app. Because one such key is shared by every install, its ingest gets
shared-key limits on top (`lib/ingest/ingest-limits.ts`: per key, per caller address, and per span
or record; `RATEL_PUBLISHABLE_KEY_LIMIT_PER_MINUTE`, `RATEL_PUBLISHABLE_SOURCE_LIMIT_PER_MINUTE`,
`RATEL_PUBLISHABLE_KEY_ITEMS_PER_MINUTE`, `RATEL_PUBLISHABLE_SOURCE_ITEMS_PER_MINUTE`, or a key's own
`rate_limit_per_minute`), and is append-only: it never replaces a stored row, opens a facts era,
rewrites the runtime catalog or restates a stored model call. `apiKeyPolicy` (`policy.ts`) is the one
place that reads a key's scopes, and `routes.test.ts` fails a bearer route that does not declare and
pass its scope (`BEARER_ROUTE_SCOPES`). `POST /api/internal/keys/resolve` is the one other key lookup: it
takes `RATEL_INTERNAL_SECRET` instead of a key and answers 404 while that is unset
([`docs/internal-api.md`](../docs/internal-api.md)). The quickstart snippets embed the newest Full key.

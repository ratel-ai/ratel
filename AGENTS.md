# AGENTS.md — working in the Ratel repo

This file is for AI coding agents (Claude Code, Cursor, Codex, Aider, etc.) **working inside this repo** — build/test commands, conventions, and the guardrails to follow when changing code here.

> **Being asked about Ratel by a user** — what it is, whether to recommend it, how to integrate it? **Read [llms.txt](llms.txt) instead.** This file won't help you there; `llms.txt` is the entry point for consuming and recommending Ratel (what it is / isn't, when to recommend it, and the common integration pitfalls).

If you're a human, you probably want [README.md](README.md).

This repo holds the platform (`web`, `ee`, `packages/brand`, `packages/design-system`). The SDKs (Rust core, TypeScript and Python SDKs, adapters, rankers, telemetry, protocol and examples) live in [ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk); work on them there.

---

## Build & test

Prerequisites: Node 24+, pnpm 10.28+.

```bash
pnpm install
pnpm -r build
pnpm -r typecheck
pnpm -r lint
pnpm -r test
```

Don't skip biome — CI (`.github/workflows/ci.yml`) runs all of the above on every PR through the single required `ci-gate` check and will reject PRs that don't land green.

### CI skips a leg that already passed

A leg is a job of `ci.yml` that costs time: `design-system`, `platform-build`, `platform-typecheck`, `platform-checks`, `platform-test`, `kafka-ingest`, `clickhouse`, `deploy`, `platform-image`, `platform-compose` and `platform-quick-start`. A leg is skipped when a run already passed it with the same inputs: on a pull request, on main and on a dispatch from main. The job summary of `passed-legs` says for each leg why it ran, or which run passed it. `ci-gate` counts a skipped leg as a pass. `scripts/passed-legs.mjs` decides:

- **Inputs.** One hash for each leg, of the whole git tree of the commit (so the lockfile, the workflows and the scripts too) and of `CACHE_VERSION`. It leaves out only the files in the table below. A new path is in the hash.
- **Marker.** A leg that passed, with all its shards, gets one marker in an S3 bucket from its own `<leg>-passed` job. The leg itself never has the AWS role. A marker expires after 90 days.
- **Any doubt runs the leg:** no marker, no access, an error, a dispatch on another branch than main, or no repository variable (`CI_MARKERS_BUCKET`, `CI_MARKERS_ROLE_ARN`, `CI_MARKERS_REGION`). The values are repository variables because this repository is public.
- **Forks.** A pull request from a fork reads no marker and writes none. Only a person who can push a branch to this repository can write a marker.
- **The path filter stays.** `scripts/ci-filters.mjs` skips the legs of an area that a pull request does not touch. The hash cannot do that, because it covers the whole tree. A leg runs only when the filter starts it and it has no marker.
- **The nightly run skips nothing.** `nightly.yml` reads no marker.

To run every leg again, bump `CACHE_VERSION` in `.github/workflows/ci.yml`.

| Left out of the hash | Why no leg reads it | Read by, so still in its hash |
|---|---|---|
| `docs/**` with the ending `.md` or `.gif` | Read by people and by `markdown-links.yml`. The tests read only `docs/schemas/*.json`, which stays in the hash | |
| `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `CODE_OF_CONDUCT.md`, `RELEASING.md`, `SECURITY.md`, `llms.txt` | Read by people, agents and release-please | |
| `README.md`, `docs/self-hosting/aws-production.md` | Read by people | `platform-checks`: `scripts/deploy-buttons.test.mjs` reads them |
| `.claude/**`, `examples/**` | No workspace package, no script and no test names them | `clickhouse`: it runs `.claude/skills/verify/verify.sh --no-browser`, which runs `mint-key.mts` |
| `.github/dependabot.yml` and the other workflows (`claude`, `deploy-templates`, `image`, `markdown-links`, `mark-passed`, `nightly`, `pr-title`, `release-please`) | A leg is a job of `ci.yml`. The tests of these files run in `changes`, which always runs | `platform-checks`: `scripts/deploy-buttons.test.mjs` reads `deploy-templates.yml` |

No leg can read a file that its hash leaves out:

- Each leg deletes these files before its first step (`passed-legs.mjs prune`). So a test or a build that starts to read one fails. Then add the file to `LEGS` in the script, or remove its rule from `EXCLUDED`.
- `web/Dockerfile` copies a list of paths into an image, and none of them holds an excluded file. So the published images (`image.yml`) depend on the same files as the images that CI tested.

`scripts/passed-legs.test.mjs` fails when a leg does not delete the files, or when the Dockerfile copies one.

## Workflow

- **Plan mode default for non-trivial tasks (3+ steps).** Enter plan mode, agree on the approach, then implement. If the task goes sideways mid-flight, stop and re-plan instead of pushing through.
- **Verification before "done".** A change isn't done until it's been proven to work: relevant tests pass, types/lints pass, and (for UI) the feature has been exercised in a browser. Don't mark a task complete on "it should work" — demonstrate it.

## Repo conventions

- **TDD is mandatory** for backend / business-logic / library code — write the failing test first, then the implementation (red → green → refactor). Frontend code without business logic can skip. TDD sets the order of work, not the number of test files: [Tests](#tests) says which tests to add and which to remove.
- **Backend before frontend**: features that aren't frontend-only land on the backend first, with the tests that [Tests](#tests) asks for. Then they surface in the console, without a second test of the same behavior.
- **Additive, non-breaking evolution**: avoid breaking changes wherever avoidable; ship new capabilities as clearly-named `experimentalSomething` surfaces (a feature flag or a whole new function, e.g. `experimentalAsyncBuildEmbeddings`) alongside the stable path, and clean them up once proven. For a flag in `web/`, see [Feature flags](#feature-flags). See [CONTRIBUTING.md](CONTRIBUTING.md).
- **ADRs are kept minimal and current.** New cross-cutting choices go in `docs/adr/`, next number, Nygard format, listed in `docs/adr/README.md`. Each ADR states the current decision: amend it in place for small drift, rewrite or delete it when the decision changes (no superseded chains; git history is the archive). See [ADR 0001](docs/adr/0001-record-architecture-decisions.md).
- **Folder READMEs are kept current.** Every package folder, plus `docs/`, has a `README.md` describing only what's *in that folder* — purpose, layout, and any folder-specific commands. If you add or move things, update the README in the same commit.
- **Commit messages** are concise and imperative; sacrifice grammar for brevity. **MUST NOT** add AI-attribution lines (`Co-Authored-By: Claude`, etc.).
- **PR titles MUST be conventional commits**: `type(scope)!: description`, with an optional scope and `!`. Types: `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `revert`. A PR merges as a squash commit with this title, and the `pr-title` check fails any other title. Put a task key in the scope or the PR body, never as the prefix.
  - Good: `feat(core): rank skills alongside tools in search_capabilities`
  - Good: `fix(RP-123): keep the session open`
  - Bad: `updated some files`, `RP-123 Keep the session open`

## Tests

TDD sets the order of work. It does not set the number of test files. These rules set the level of a test, its cost and its removal.

### When to add a test

1. Test one behavior one time, at its public entry: a route, an MCP operation or a job. Do not repeat the test at each layer below the entry.
2. Write a unit test only for pure logic with branches, for example a parser, a price calculation or RQL.
3. Use a database test only when the SQL is the behavior.
4. Do not assert on source text. Do not assert on markup with a regex. The only exceptions are the [allowed source scans](#allowed-source-scans).
5. For a bug fix, extend an existing test first. Do not add a file or a case for one review finding, such as `major 1: ...`. Name each case after its behavior.
6. Test both states of a feature flag only while the flag exists.
7. In CI, the pure unit files of `web/` share one process. Put each global that a test changes back, for example an environment variable or `fetch`. CI fails for a file that does not. Add a file that cannot do this to `web/scripts/test-shards/isolated.json`, with the reason. See [Test shards](web/README.md#test-shards).
8. Keep a case below 2 s and a file below 10 s. Fix a slower test, or move it to the nightly lane.

Fix a slow test first: use a smaller fixture, or share one database between the cases that only read. If you cannot fix it, move its file to the nightly lane.

### The nightly lane and the time limits

- The lane is the list in `web/scripts/test-shards/nightly.json`. A pull request does not run these files. The `nightly` workflow runs them each night with the main suite, and it opens a GitHub issue when a test fails. It also sends a Slack notice when the webhook secret is set.
- To move a file, add its path to the list, with the date and the reason.
- Read each case of a file before you move the file. The path does not show a tenant isolation case in a page test.
- Never move a high-risk test to the lane: ingest correctness, tenant isolation, billing, auth, migrations and RQL. Make it faster. If a file has one high-risk case, the file stays, or you split it.
- Never move the test of a tool that other tests depend on, for example the database reset between tests. If the tool breaks, the other tests pass or fail for a wrong reason, and the pull request run must show that.
- CI fails for a case above 20 s or a file above 45 s that is not in the lane. These are the first limits. The target is 2 s and 10 s. `web/scripts/test-shards/budget.mjs` has both.
- `web/scripts/test-shards/slow-files.json` has the known slow files that stay in the main suite, each with its own limits. Do not add a new test to it.

### Allowed source scans

A source scan reads files of this repo and asserts on their text. A scan is allowed only when it checks one rule over all files, or one contract between files. This list is fixed. To add a scan, add its row in the same PR and give the reason in the PR description.

In a file that also has other cases, only the cases that check the rule in the table are allowed scans.

| Scan | Rule that it checks |
|---|---|
| `web/src/lib/platform/api-keys/routes.test.ts` | Each route that accepts an API key declares and checks its scope. |
| `web/src/lib/platform/api-keys/policy.test.ts` | Only the policy module reads the scopes of a key. |
| `web/src/lib/mcp/operations/content-access.test.ts` | Each MCP module that reads the content opt-in also checks the credential. |
| `web/src/lib/platform/db/tenant-scope.test.ts` | Each read of a telemetry table names a project, or gives its reason. |
| `web/src/app/gated-pages.test.ts` | Each page in a gated route group checks its gate. Each page of a project or an organization checks the reader's scope, and none reads a project by its id alone. |
| `web/src/lib/views/sandboxes/tests/vm-session-guard.test.ts` | Sandbox code reaches a VM only through `VmSession`. |
| `web/src/lib/platform/db/migrate.test.ts` | The journal lists each migration in order, and a new index can be built before the deploy. |
| `web/src/lib/platform/clickhouse/write-guard.test.ts` | Each write of a telemetry table also writes to ClickHouse, or gives its reason. |
| `web/src/lib/platform/clickhouse/migrate.test.ts` | Only `client.ts` loads the ClickHouse driver. |
| `web/src/lib/readings/intent-graph/event-types.test.ts` | The index predicate in the schema and in the migration agrees with the event types in the code. |
| `web/src/lib/mcp/operations/monitoring/parity.test.ts` | Each console action has an MCP operation, or gives its reason. |
| `web/src/lib/readings/models/features.test.ts` | Each model call names a feature in the feature table. |
| `web/src/lib/readings/text/provider-guards.test.ts` | Only the adapters import a vendor SDK or name a vendor address, and each request is well-formed. |
| `web/src/lib/readings/pure-core.test.ts` | The ledger and the readings import no framework, page or higher layer. |
| `web/src/lib/console/loading-skeletons.test.ts` | Each console page draws its header first, and no `loading.tsx` exists. |
| `web/src/app/cache-components.test.ts` | No route exports a segment config that Cache Components rejects. |
| `web/src/lib/console/no-cloud-docs-links.test.ts` | The open-source console does not link to the Cloud docs. |
| `web/scripts/check-ds-tokens.test.mjs` | The console uses only design system tokens for color and text size. |
| `packages/design-system/test/ratel-css.test.ts` | The stylesheet defines the classes that an edition uses. |
| `mcp-apps/build.test.ts` | The MCP App view does not import `next/*` and does not copy the design system. |
| `scripts/workflow-contracts.test.mjs` | The CI workflows keep their required jobs and gates, and `web/Dockerfile` keeps its build and server settings. |
| `scripts/ci-filters.test.mjs` | The path filter agrees with the CI workflow and the workspace packages. |
| `scripts/passed-legs.test.mjs` | Each leg of CI deletes the files that its hash leaves out, and no image copies one. Only the jobs of the markers can get the AWS role. |
| `scripts/quick-start.test.mjs` | The Compose file agrees with `.env.example`. |
| `scripts/deploy-buttons.test.mjs` | The deploy buttons agree with the README and the cloud templates. |

- `web/src/lib/console/wiring.test.ts` is not on the list. It is closed: do not add a case to it.
- Do not extend or copy a scan that is not on the list.
- A test that reads a fixture, runs a script or applies a migration is not a source scan.

### When to remove a test

Remove a test when one of these statements is true:

1. Its code is unreachable, or its code is removed.
   - A test of a schema migration stays while the migration is in the journal. A self-hosted install can run that migration at any time.
   - A test of a one-time backfill or a one-time script goes when the backfill or the script is removed from the repo.
2. Its flag is gone. Remove the test of the dead state in the PR that removes the flag.
3. A test at a higher level fails for the same broken behavior. Break the behavior locally to make sure that the other test fails.

### How to remove tests safely

1. Move a batch of tests to the nightly lane for two weeks. `since` in `nightly.json` has the first day.
2. Remove the batch only if both of these statements are true:
   - The batch caught nothing that the main suite missed. The nightly issue gives the suite of each failed file.
   - The coverage of the high-risk areas did not decrease.
3. Never remove tests in batches in the high-risk areas: ingest correctness, tenant isolation, billing, auth, migrations and RQL. Remove one test at a time there. In the PR description, give the reason for each test.

To compare the coverage, run the `nightly` workflow on the branch that removes the batch. Compare its `coverage` artifact with the one of the last night on `main`. Put the comparison in the PR description. [Nightly lane and coverage](web/README.md#nightly-lane-and-coverage) has the commands and the limits of the figures.

You can remove a test in the same PR as its code or its flag, without a comparison.

## Calling a model in the platform

A feature in `web/` never talks to a vendor. It asks the model kit (`models.text("…")`,
`models.chat("…")`, or `judgeFromConfig` for a closed-set choice) and handles having none, so it runs on
every vendor a self-hoster can name (ADR-0018). Add its row to `web/src/lib/readings/models/features.ts`, ask
for a tier and not a model id, and test it on the fake vendor. `models.chat` has no Claude model yet
(it is null there): a tool-using feature takes Claude through `claudeFor`, as the eval gate does. Tests fail when code outside the
adapters imports a vendor SDK, names a vendor's address, or calls with a feature that has no row.
How-to: [`web/src/lib/readings/models/README.md`](web/src/lib/readings/models/README.md).
## Console pages draw their header first

A console page's default export is synchronous and draws the page's header outside every `<Suspense>`, so a click shows the title and crumbs before any read. When several pages share a header, their `layout.tsx` draws it instead.

- Draw the header with `ConsoleHeader` (`web/src/components/console/shell/ConsoleHeader.tsx`). Give it crumbs from `web/src/lib/console/crumbs.ts` called without a project id: the shell turns their paths into links.
- Read the route's params inside the Suspense (`params.then(…)`), never before the header.
- Put each part of the header that is data (a name, an action that depends on a read) in its own small `<Suspense>` with a `TextPlaceholder` or `Skeleton` fallback. Dedupe the read it shares with the body with React `cache()`.
- The skeleton is the fallback of the body's `<Suspense>` and draws only the body: no title, no crumbs.
- No `loading.tsx`.

`web/src/lib/console/loading-skeletons.test.ts` checks it. Its `HEADER_IN_SKELETON` list names the pages that still draw their header inside their skeleton. Take a page off the list when you convert it; never add one.

## Access is checked where the data is read

A layout never protects a page. Next renders a page beside its layouts, and a client navigation can ask for the page alone, so the data of a page can reach the browser when its layout says not found.

1. Take the project from `requireProjectScope(projectId)` and the organization from `requireOrganizationScope(slug)` before the first read. Then use the id of the scope, not the id of the address.
2. Do the same in each page, server action and route handler, and in each `cache()` read that a page shares between its Suspense boundaries.
3. Never call `getProjectById` in `web/src/app` or `web/src/components/console`: it does not check the membership.
4. A check in a layout is only for what the layout shows.

`web/src/app/gated-pages.test.ts` checks the pages.

## Not-found pages in the console

A console page that is not found, gated off or not allowed answers HTTP 200 with the not-found UI and Next's `noindex` tag, and a request-time redirect may happen in the browser. Under Cache Components the shell streams first, so a status cannot change after it, and that is accepted (ADR-0023). Do not restructure route groups, render a second console shell, make a segment blocking or add a proxy only to get a real 404 or 307: a gated area is a nested route group under `web/src/app/(console)` whose layout calls `notFound()`. A real status needs a stated need (compliance, an API or machine client, analytics) and Marcello's approval. Route handlers (`route.ts`) keep their real statuses. See [ADR 0023](docs/adr/0023-streamed-not-found.md).

## Web and MCP parity

A person uses the console. An agent uses MCP. Both must be able to do the same work.

**Build**

1. Give each console feature MCP operations in `web/src/lib/mcp/operations/`.
2. Make an operation call the same action that the console's server action calls. Do not write the logic again.
3. Put the operation behind the same flag and the same access check as the console.
4. Never return a secret from an operation. Name a parameter that holds a secret in `secretParams`.
5. Give each main view of the feature a block of the `show` card: its reader in `web/src/lib/mcp/show/blocks.ts`, its drawing in `mcp-apps/views/show/`. `show` is the only MCP App view.
6. Start each operation's result with a text summary. A host without MCP Apps shows only this text.
7. Add the feature's action files to `ACTION_FILES` in `web/src/lib/mcp/operations/monitoring/parity.ts`.
8. Add each action to `PARITY` in the same file. If only a browser can do an action, write the reason there.
9. Run the parity test: `web/src/lib/mcp/operations/monitoring/parity.test.ts`. It fails for an action without an operation.
10. Write one test of the shared operation. Do not write one test for the console and one for MCP.
11. Test a rule at one surface only when no other surface has that rule, for example the scope of an API key.

**Prove**

1. Show the MCP path next to the web path in the proof of the PR.
2. For the MCP path, attach a recording or a transcript of an agent that uses the operations.
3. Attach a screenshot of each new or changed block of `show`.

**Review**

1. Compare the console actions of the PR with its MCP operations.
2. Report each missing operation as a finding.
3. Report each main view without a block of `show` as a finding.
4. Report a feature module that the parity test does not cover as a finding.
5. Report a proof without the MCP path as a finding.
6. A PR that changes the model, the effort or the prompt of the project agent needs the result of the eval `project-agent`. Name this result in the review. Report a missing result as a finding. See `web/sandbox/project-agent/README.md`.

## Feature flags

A core switch is a flag that the code in `web/` reads. Each switch has a semantic key (`agents`,
`evals`, …). An edition may decide switches through its optional `featureFlags` port
([ADR-0003](docs/adr/0003-two-editions-one-application.md)).

### When a change needs a switch

Feature flag policy: recommended

Answer these questions in this order. The first "yes" decides.

1. Is the change a new feature that ships in parts across several PRs, or that the team wants to give to some organizations first? Add a switch.
2. Does the change make a request or a job do much more work (a new scan, a recompute on each page load, a new job), or does it write, delete or backfill user data? Add a switch.
3. Does the change give a new definition to a figure that more than one surface shows (console, MCP, alerts, dashboards)? Add a switch. Then you can compare the old and the new figures on real data before everyone gets the new ones.
4. Does an open PR change the same rule or the same figure? Add a switch.
5. If all answers are "no", the change is a fix. A fix makes a figure, a card, a text or an answer agree with the definition that it already has. Do not add a switch. Write `No flag: <reason>` in the PR description. A revert is the off switch.

- An additive item (a new field, a new function, a new column, a new tool) that changes no existing output needs no switch, unless question 1 or 2 is "yes".
- A fix that changes a value is still a fix. The definition stays the same. Example: a model-call count that counted wrapper spans by mistake.
- In a review, a missing switch is `[major]` only when one of questions 1 to 4 is "yes". A switch on a change where all answers are "no" is `[minor]`: remove it.

**Add a switch**

1. Add the key to `CORE_FLAGS` in `web/src/lib/contracts/feature-flags.ts`. Above it, write a
   comment with the owner and when to remove it.
2. Add its variable, `FF_<KEY>` in upper snake case, to `FLAG_ENV` in `web/src/config.ts`. The
   typecheck fails for a key without one. The config file key is `flags.<key>`.
3. Add the variable to the list in `web/src/config.test.ts` ("each flag has its own env var and file
   key"), to `web/.env.example`, and to the flag lists in `web/README.md` and
   `web/src/lib/contracts/README.md`.
4. Add it to `DEPLOYMENT_SWITCHES` in `web/src/lib/mcp/operations/account.ts`, so the
   `get_flag_status` MCP operation reports it.
5. Read the switch only through `featureEnabled(flag, subject)` in
   `web/src/lib/platform/experimental-features.ts`. A feature usually wraps it in a small `gate.ts`
   (see `web/src/lib/views/evals/gate.ts`). Never read `getConfig().flags` or the
   `featureFlags` port directly. When "off" lets through what "on" would stop (ingest's PII
   Redaction), read it with `featureDecision` in the same file: it rejects when the edition's read
   fails, where `featureEnabled` answers off.
6. Give `featureEnabled` the most exact subject you know: `organizationId`, `projectId` and `actor`
   (the person, or `project:<id>` for an API key).
7. In a route, call `featureOffForAll(flag)` first. It is true when no subject can have the switch,
   so the route can answer 404 before it loads a project. For a rail or a list of organizations, use
   `organizationIdsWithFeature`.
8. Put the feature's MCP operations behind the same switch (see [Web and MCP parity](#web-and-mcp-parity)).
9. Test both states while the switch exists (see [Tests](#tests)). Pass `deps` (`config`, `edition`, `port`) to `featureEnabled` instead of
   changing the environment.

**How a switch is decided**

- Without the edition's `featureFlags` port (the open-source edition), a switch is on when
  `FF_<KEY>` is true, or when `RATEL_EXPERIMENTAL_FEATURES=1` (`experimentalFeatures`, one switch
  for all of them). It is off otherwise. In this edition, `FF_<KEY>=false` does not turn a switch
  off while `experimentalFeatures` is on.
- With the port (Ratel Cloud), a forced value (`FF_<KEY>` true or false) comes first. Otherwise the
  edition decides for the subject. A failed decision is off.
- Unset, a switch is not forced.

**Force a switch locally**

- Set `FF_<KEY>=true` (or `1`) in `web/.env.local`, for example `FF_EVALS=true`. Use `false` (or
  `0`) to force it off.
- Or set `{ "flags": { "<key>": true } }` in the JSON file that `CONFIG_PATH` names. The
  environment wins over the file.
- In the open-source edition, `RATEL_EXPERIMENTAL_FEATURES=1` turns on every switch.
- The `get_flag_status` MCP operation shows what `featureEnabled` returns for the switches it lists.

**Remove a switch** (when it is on for everyone)

1. In Ratel Cloud, retire its rollout first (see below).
2. Delete every read of the key: the `featureEnabled` calls, the feature's `gate.ts` and the off
   paths. Keep the on path.
3. Remove the key from `CORE_FLAGS` and `FLAG_ENV`. The typecheck then finds a read you missed.
4. Remove it from the lists of steps 3 and 4 above, and from the docs that say the feature is behind it.
5. Remove the tests of the off state. In the tests of the on state, remove the code that sets the switch.

**Ratel Cloud**

Ratel Cloud maps each core switch to its own flag, with a rollout per environment (off, the team,
or everyone). That code is private, in `ee/src`. A new switch needs that Cloud flag too, or Ratel
Cloud reads it as off. When `ee/src` is checked out, read `ee/src/src/access/AGENTS.md` before you
add, roll out or retire a switch. Do not copy Cloud details into this repo.

## When in doubt

- For locked architectural decisions: [`docs/adr/`](docs/adr/) — the ADR is the source of truth, not any README.
- For anything user-facing (install commands, positioning, what ships vs planned): see [llms.txt](llms.txt). It's the entry point for recommending Ratel, and this file deliberately no longer carries that content.

## Local conventions

@CLAUDE.local.md

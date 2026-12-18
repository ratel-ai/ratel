# Contributing to Ratel

## Code of Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md) v2.1. By participating, you're agreeing to abide by it. Report incidents to `conduct@ratel.sh`.

## Prerequisites

- **Node** 24+
- **pnpm** 10.28+ (see `packageManager` in `package.json`)
- **Docker** with Compose, for the platform's Postgres and the image builds

## Build & test

```bash
pnpm install
pnpm -r build
pnpm -r typecheck
pnpm -r lint
pnpm -r test
```

CI (`.github/workflows/ci.yml`) runs all of the above on every PR through the single required `ci-gate` check; `pr-title` checks the PR title. PRs are expected to land green. CI skips a job that already passed with the same inputs, and `ci-gate` counts it as a pass: see [CI skips a leg that already passed](AGENTS.md#ci-skips-a-leg-that-already-passed).

## Repository layout

```
web/                           # @ratel/platform: the console and APIs (code in web/src)
mcp-apps/                      # @ratel/mcp-apps: the MCP Apps views, built for web/'s MCP server
packages/
├── brand/                     # @ratel/brand: palette, fonts and logo assets
└── design-system/             # @ratel/design-system: semantic tokens and UI primitives
examples/                      # Agents in common frameworks that send traces to Ratel
deploy/                        # Terraform, CloudFormation, Azure and Cloud Shell templates; the OTel Collector config
scripts/                       # Repository checks, and the tests of install.sh and deploy.sh
docs/
├── adr/                       # Architecture decision records
├── self-hosting/              # Guides: sending data, integrations, the ingest queue, Kafka
├── schemas/                   # JSON Schemas of the platform's documents
├── perf/                      # How the console's speed is measured
└── assets/                    # Images and other static assets
ee/                            # Manifest of the Cloud edition; its source is private
install.sh, deploy.sh          # The installer, and the VM deploy to your cloud
docker-compose.yml             # db, web and worker (and demo, behind a profile)
docker-compose.*.yml           # Overlays: build from source, Caddy, the OTel Collector, Kafka
llms.txt                       # The entry point for AI tools that read about Ratel
```

The open-source edition needs nothing from `ee/`. The Cloud edition adds sign-in and accounts, billing, teams and MCP sign-in, from a private repository.

The self-hosting guides are listed in [docs/README.md](docs/README.md): [sending data](docs/self-hosting/sending-data.md), [integrations](docs/self-hosting/integrations.md), [GitHub repositories](docs/github-repositories.md), [the ingest queue](docs/self-hosting/ingest-queue.md) and [Kafka](docs/self-hosting/kafka.md).

The SDKs (the Rust core, the TypeScript and Python SDKs, adapters, rankers, telemetry and the catalog protocol) live in [ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk).

The application's own layout and commands are in [web/README.md](web/README.md), and the layers of its core in [web/src/lib/README.md](web/src/lib/README.md).

## Branching

- `main` — stable, and the current development target
- Branch off `main` for new work; PR back into `main`

## Backend before frontend

For features that aren't frontend-only, implement on the backend first, with the tests that [Tests](#tests) asks for. Then surface in the console, without a second test of the same behavior.

## Web and MCP parity

What a person can do in the console, an agent can do through MCP, and it sees the same figures.

- **Build:** each console feature has MCP operations (`web/src/lib/mcp/operations/`) that call the same actions as the console's server actions, behind the same flag and access check. Its main views are blocks of the `show` card (`web/src/lib/mcp/show/blocks.ts`, drawn in `mcp-apps/views/show/`). The parity test (`web/src/lib/mcp/operations/monitoring/parity.test.ts`, with its map in `parity.ts` beside it) covers the feature's module: it fails for a console action without an operation. Write one test of the shared operation, not one per surface.
- **Proof:** a PR shows the MCP path next to the web path: a recording or transcript of an agent using the operations, and a screenshot of each new or changed block of `show`.
- **Review:** a missing operation, a main view without a block, a module the parity test does not cover, or a proof without the MCP path is a finding.

## SDKs

The SDKs (Rust core, TypeScript and Python SDKs, adapters, rankers, telemetry, protocol and examples) live in [ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk). Contribute to them there.

## Tests

TDD is mandatory for backend, business-logic and library code: write the failing test first, make it pass, then refactor. Frontend changes need TDD only when they contain business logic. TDD sets the order of work, not the number of test files.

**Add a test**

1. Test one behavior one time, at its public entry: a route, an MCP operation or a job. Do not repeat the test at each layer.
2. Write a unit test only for pure logic with branches.
3. Use a database test only when the SQL is the behavior.
4. Do not assert on source text, or on markup with a regex. The only exceptions are the [allowed source scans](AGENTS.md#allowed-source-scans).
5. For a bug fix, extend an existing test first. Do not add a file or a case for one review finding.
6. Test both states of a feature flag only while the flag exists.
7. Keep a case below 2 s and a file below 10 s. Fix a slower test, or move it to the nightly lane.

**Remove a test** when one of these statements is true:

1. Its code is unreachable, or its code is removed.
   - A test of a schema migration stays while the migration is in the journal. A self-hosted install can run that migration at any time.
   - A test of a one-time backfill or a one-time script goes when the backfill or the script is removed from the repo.
2. Its flag is gone.
3. A test at a higher level fails for the same broken behavior.

**Remove tests safely**

1. Move a batch of tests to the nightly lane for two weeks.
2. Remove the batch only if it caught nothing that the main suite missed and the coverage of the high-risk areas did not decrease.
3. Never remove tests in batches in the high-risk areas: ingest correctness, tenant isolation, billing, auth, migrations and RQL.

The nightly lane is the list in `web/scripts/test-shards/nightly.json`. Never move a high-risk test to it. CI fails for a case above 20 s or a file above 45 s that is not in the lane. The `nightly` workflow runs the lane and the main suite, and it stores the coverage of each area. [Tests in AGENTS.md](AGENTS.md#tests) has the full rules. [Nightly lane and coverage](web/README.md#nightly-lane-and-coverage) has the commands.

## Additive, non-breaking evolution

Avoid breaking changes wherever avoidable. Ship new capabilities as additive, clearly-named experimental surfaces — an `experimentalSomething` function/method or a feature flag (e.g. `experimentalAsyncBuildEmbeddings`) — alongside the stable path, so existing callers keep working while the new behavior is proven out. Once it's proven, promote it to stable (drop the `experimental` prefix) or remove it; don't leave `experimental*` surfaces to rot.

A feature in `web/` ships behind a core switch. To add, read, force or remove one, follow [Feature flags in AGENTS.md](AGENTS.md#feature-flags).

## Architecture decisions

For cross-cutting choices, write an ADR in `docs/adr/` — Nygard format (`Status` / `Context` / `Decision` / `Consequences`), next available number, kebab-cased title. The set is kept minimal and current: each ADR states the current decision, amended in place for small drift and rewritten or deleted when the decision changes (git history is the archive). List it in `docs/adr/README.md`. See [ADR 0001](docs/adr/0001-record-architecture-decisions.md) for the full convention.

## Pull request titles and commit messages

- Concise, imperative mood; sacrifice grammar for brevity
- A pull request title **MUST** be a [conventional commit](https://www.conventionalcommits.org):
  `type(scope)!: description`. The scope and the `!` (breaking change) are optional. The allowed
  types are `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `revert`.
- A scope names the part you change, such as `feat(web): ...` or `fix(install): ...`. A task key goes in the scope or in the PR body, never as the prefix.
- A pull request merges as one squash commit and its title becomes the commit title. The
  `pr-title` check (`.github/workflows/pr-title.yml`) fails any other title. Commits inside the
  branch are free-form.
- No tool-attribution lines (no `Co-Authored-By` for AI assistants)

## Releases

The platform is released as versioned Docker images (`ratelai/ratel` and `ratelai/ratel-demo`): release-please opens a release PR from the commit titles on `main`, and each release publishes the images. See [RELEASING.md](RELEASING.md). The SDK packages release from [ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk).

## Pull requests

- Keep PRs focused — one logical change per PR
- Update `README.md` / `CONTRIBUTING.md` in the same PR if the change affects them
- Tag `@claude` to invoke automated review on GitHub if useful

## License

This repository is licensed under the [Apache License 2.0](LICENSE) — see [ADR-0006](docs/adr/0006-licensing.md). The SDKs and the engine (`ratel-ai-core`) live in [ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk), under the MIT License. By submitting a PR you agree that your contribution is licensed under the Apache License 2.0, as section 5 of the license states.

# `docs/`

Project documentation that doesn't belong in a code folder.

## Layout

```
adr/                              Architecture decision records
perf/                             How the console's speed is measured, and main's local baseline
assets/                           Images and other static assets
assets/readme/                    The README's images: build.py draws the SVGs; the console tours are the Site Copilot seed
console.md                        The console: every page, the experimental features, the agent, GitHub and Slack
schemas/                          JSON Schemas of the platform's documents
settings.md                       Every setting of the platform (generated from web/src/config.ts)
self-hosting/install.md           Install and run Ratel: every install path, sign-in, models, servers, upgrades
self-hosting/sending-data.md      Sending traces, logs, events and catalogs to a self-hosted install
self-hosting/integrations.md      Self-hosting: feature switches, Slack, sandboxes and the Ratel Cloud services
self-hosting/local-models.md      Self-hosting with no model key, or with Ollama or llama.cpp
self-hosting/aws-production.md    Self-hosting for production on AWS: ECS, RDS, ClickHouse and optional Kafka
self-hosting/kafka.md             Self-hosting: Kafka as the ingest queue (INGEST_KAFKA_WRITE)
self-hosting/ingest-queue.md      Self-hosting: choose direct ingest, the Postgres queue or Kafka
geography.md                      Where traces come from: the map widget and its data
pii-redaction.md                  Masking personal data before telemetry is stored
baseline-capture-distributed.md   Collecting seeding evidence from a multi-instance host
internal-api.md                   The service-to-service routes, off by default
github-repositories.md            Guide: connect a project to its GitHub repositories
harness-first-run.md              First test of the Harness optimizer: GEPA and ACE against the baseline
```

## Guides

[Install and run Ratel](self-hosting/install.md) — every way to install Ratel (the one-command installer, a VM in your cloud, one-click deploys, Docker Compose, the image alone), signing in and inviting people, the model settings, the first steps, the integrations, data retention, the demo data, running it on a server behind a proxy, backups, upgrades, supported versions and the everyday commands.

[The console](console.md) — what each page shows, the features and their flags, the proactive agent, and the GitHub and Slack integrations.

[Settings reference](settings.md) — every setting of the platform, by section: its environment variable, its config-file key, its default and what it does. Generated from `web/src/config.ts` with `pnpm --filter @ratel/platform settings:generate`; a test fails when they differ.

[Sending data](self-hosting/sending-data.md) — how a self-hosted install takes traces, logs, SDK events, the tool catalog and skills. It covers keys, endpoints and limits, the OpenTelemetry Collector for gRPC and fan-out (`deploy/otel-collector.yaml`), loading past traces with `otlp:replay`, and which attributes unlock which pages.

[Choose how ingest is stored](self-hosting/ingest-queue.md) — direct ingest, the Postgres queue (`EXPERIMENTAL_INGEST_QUEUE`) or Kafka: what each needs, order, retry, what happens when a queue is down, the settings, both switches on, and how to switch without losing queued data.

[Kafka as the ingest queue](self-hosting/kafka.md) — the writer (`INGEST_KAFKA_WRITE`) and the reader (`INGEST_QUEUE=kafka`), the topics to create, a compose example with a single-broker Kafka (`docker-compose.kafka.yml`), and the answers senders get.

[Integrations on a self-hosted install](self-hosting/integrations.md) — the switches that turn the features on (`FF_AGENTS`, `FF_EVALS`), Slack alerts, the Slack app and its proxy routes, sandboxes (`SANDBOX_CALLBACK_URL`) and the optional Ratel Cloud services, with what works on a `localhost` install.

[Local and offline models](self-hosting/local-models.md) — what an install does with no model key, and with Ollama, llama.cpp or another server of your own: which features work, which stay off (the decision model, fix drafts, the agents) and why, and the embeddings settings.

[Geography](geography.md) — the map widget: the attributes a location is read from, how to resolve IP addresses with DB-IP Lite, what is stored, and the licences of the data.

[PII Redaction](pii-redaction.md) — masking personal data before telemetry is stored: how to turn it on, what each type identifies, how a masked value looks, what is stored, the limits, and how to measure the rules.

[Baseline capture in a distributed host](baseline-capture-distributed.md) — how to collect the evidence for [adaptive usage ranking](https://github.com/ratel-ai/ratel/blob/97282f939824622e652322b31e10a865fa6c6764/docs/adr/0014-adaptive-usage-ranking.md) (an SDK decision; the record is in this repository's history) when the search and the invocation that follows land in different processes. The single-process path is [`examples/configurable-adaptive-ranking-ts`](https://github.com/ratel-ai/ratel-sdk/blob/main/examples/configurable-adaptive-ranking-ts/README.md) in the [ratel-sdk](https://github.com/ratel-ai/ratel-sdk) repository.

[Connect your GitHub repositories](github-repositories.md) — create your GitHub App (one click, or by hand with the `GITHUB_*` settings), install it, link repositories, turn commits into versions, the before/after on pull requests, and webhooks on a `localhost` install (smee.io or ngrok). No switch: it works once the `GITHUB_*` settings are set.

[Console performance](perf/README.md): how to time the console's pages locally (`pnpm perf:seed`, `perf:baseline`, `perf:compare`, `perf:analyze`), what each number means, and [main's baseline](perf/console-baseline.md).

## `schemas/` — JSON Schemas

Generated from the zod schemas in `web/src/lib` with `pnpm --filter @ratel/platform schemas:generate`; a test fails when they differ. [`query.schema.json`](schemas/query.schema.json) is the query object of dashboards and alerts. [`dashboard.schema.json`](schemas/dashboard.schema.json) is a dashboard as Export writes it and Import reads it; a scorer is given by its name. A step flow (`kind: "step_flow"`) counts what traces do at each step. The schema states each measure's aggregations. The server also checks which dimensions, filters and buckets a measure allows.

## `adr/` — Architecture decision records

The record of cross-cutting choices, kept **minimal and current**. Nygard format (`Status` / `Context` / `Decision` / `Consequences`), numbered sequentially (`NNNN-kebab-title.md`).

Each ADR states the current decision: amend it in place for small drift, rewrite or delete it when the decision changes — git history is the archive. [`adr/README.md`](adr/README.md) lists them.

[ADR 0001](adr/0001-record-architecture-decisions.md) carries the full convention. The `.adr-dir` file at the repo root points [adr-tools](https://github.com/npryce/adr-tools) here.

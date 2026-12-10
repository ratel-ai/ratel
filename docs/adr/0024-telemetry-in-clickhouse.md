# 24. Telemetry is stored in ClickHouse, and RQL runs there

## Status

Accepted 2026-12-09. Stage 0 is in place: the settings, the client, the migration runner, the
compose overlay and the CI job. The tables come next (see "The tables"). Nothing reads or writes
ClickHouse yet.

## Context

Telemetry is most of the data and most of the read cost. Spans (`otel_spans`), logs (`otel_logs`),
trace summaries (`otel_trace_summaries`) and scores (`trace_scores`) grow with each customer's
traffic. Dashboards, Explore, alerts and the MCP tool `run_rql` scan them by project and time
range. On large projects, Postgres answers these scans too slowly: the RQL views
([ADR-0011](0011-rql-query-language.md)) also compute `tasks` and `tools` with a subquery per row.

A column store reads only the columns a query names, compresses them well, and aggregates
billions of rows in seconds. ClickHouse is open source, self-hostable, and has a Node client over
HTTP.

## Decision

1. **Telemetry only.** ClickHouse stores spans, logs, trace summaries, scores and the rows derived
   from them (model calls, tool calls, trace tasks). Postgres keeps all other data: projects,
   catalogs, users, jobs, settings, and the analysis that is not telemetry.
2. **A server we run.** Ratel Cloud runs its own ClickHouse cluster on EC2 (in `ratel-platform`,
   `infra/`), not a managed service. A self-hoster runs one server next to Postgres.
3. **Required in the end, optional now.** Each deployment will need ClickHouse. Until the last
   stage, `telemetry.clickhouse.url` stays optional: with no URL, the app runs on Postgres alone and
   never loads `@clickhouse/client`.
4. **The order of the stages.**
   0. The decision, the settings, the client, the migration runner, local and CI servers.
   1. The tables, empty (schema only).
   2. Dual write: ingest writes telemetry to Postgres and ClickHouse.
   3. Backfill: the history is copied into ClickHouse.
   4. RQL reads ClickHouse, behind a switch per deployment.
   5. The other readers move to ClickHouse.
   6. The Postgres writes stop and the Postgres telemetry tables are dropped. This stage needs an
      explicit go from the owner: it cannot be undone.
5. **One engine family.** Each table is a `ReplacingMergeTree(version, is_deleted)` with
   `project_id` first in its key. A change writes a new row with a higher `version`; a delete writes
   a row with `is_deleted = 1`. A read that must see one row per key uses `FINAL`.
6. **Isolation by project.** RQL will run as a read-only ClickHouse user with a row policy on
   `project_id`, set per query. The proof (a query without the project setting fails; a query
   cannot read another project) moves to stage 2, with the tests.

### Settings

`telemetry.clickhouse` in `web/src/config.ts`:

| Setting | Environment | Default | Meaning |
| --- | --- | --- | --- |
| `url` | `CLICKHOUSE_URL` | unset | The HTTP interface, e.g. `http://localhost:8123`. Unset: no ClickHouse. |
| `user` | `CLICKHOUSE_USER` | unset (`default`) | The login. |
| `password` | `CLICKHOUSE_PASSWORD` | unset | Its password. |
| `database` | `CLICKHOUSE_DATABASE` | `ratel` | The database of the telemetry tables. The runner creates it. |
| `cluster` | `CLICKHOUSE_CLUSTER` | unset | Set: tables are `Replicated*` and DDL runs `ON CLUSTER`. |
| `requestTimeoutMs` | `CLICKHOUSE_REQUEST_TIMEOUT_MS` | `30000` | The timeout of one request. |

### Code

`web/src/lib/platform/clickhouse/` (layer L1):

- `client.ts`: `openClickHouse` loads the driver with `await import`, on the first call only.
  `clickHouse()` is the process's one client, or null without a URL. `next.config.ts` keeps the
  driver out of the bundles (`serverExternalPackages`).
- `migrate.ts`: the runner. It applies the numbered files `migrations/NNNN_name.sql` in order,
  each once, and records each in its own journal table, `ratel_migrations`. A file writes
  `{on_cluster}` in each DDL statement and a plain engine. With a cluster, the runner writes
  `ON CLUSTER <cluster>` and the `Replicated*` twin of each engine. An applied file that changed or
  is gone stops the runner before it applies anything. Each statement must be safe to run twice
  (`IF NOT EXISTS`).
- `test-support.ts`: `createTestClickHouse()` gives a test file a migrated throwaway database on
  the server of `TEST_CLICKHOUSE_URL`. Without that variable, the ClickHouse tests skip.

The process that migrates Postgres at boot (`lib/jobs/boot-plan.ts`) also migrates ClickHouse,
when a URL is set. A failure exits, as for Postgres. `pnpm --filter @ratel/platform migrate` does
the same for operators who migrate as a separate step.

### Local and CI

`docker-compose.clickhouse.yml` adds a ClickHouse server (`clickhouse/clickhouse-server:25.8`, an
LTS release) next to Postgres and gives `web` and `worker` its URL:

    docker compose -f docker-compose.yml -f docker-compose.clickhouse.yml up -d --wait

It stays an overlay, as Kafka is, until ClickHouse is required (stage 6). Then the service moves
into `docker-compose.yml`, and `install.sh` and the cloud-init of `deploy/terraform/` start it.

The CI job `clickhouse` runs the ClickHouse tests against a service container and is in the needs
of `ci-gate`.

### Benchmark

Not done. With a two-day deadline, the owner chose the table keys of the plan without a
measurement (2026-12-10). The gain is measured on staging when RQL runs on ClickHouse (stage 4).

## The tables

Stage 1 adds them; this section lists their keys and the RQL columns each one serves.

## Consequences

- A deployment runs one more service. Until stage 6 it is optional; after, each deployment needs it.
- Two stores hold telemetry during stages 2 to 5. Postgres stays the source of truth until RQL and
  the other readers are moved and checked.
- A table change is a new numbered file. An applied file is never edited.
- `FINAL` makes a read merge versions at query time. Reads that can accept a duplicate row skip it.
- The isolation of RQL moves from the Postgres role and views to a ClickHouse user and row policy.

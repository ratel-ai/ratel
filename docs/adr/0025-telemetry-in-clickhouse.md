# 25. Telemetry is stored in ClickHouse, and RQL runs there

## Status

Accepted 2026-12-09. Stages 0 and 1 are in place: the settings, the client, the migration runner,
the compose overlay, the CI job and the eight empty tables (see "The tables"). Nothing reads or
writes ClickHouse yet.

Amended 2026-12-14: a deployment can make ClickHouse the only store of six trace tables (decision
postgres-removed, "Amendment 2026-12-14" below).

Amended 2026-12-15: stage 6 is done in the open code. ClickHouse is required, it is the only store
of the six trace tables, and the Postgres side is removed: the setting `telemetry.clickhouse.only`,
the dual write, the backfill, the reconcile, the way back, the Postgres engine of RQL and the six
Postgres tables ("Amendment 2026-12-15" below). It replaces the parts of this record that describe
two stores.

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
6. **Isolation by project.** RQL runs as a read-only ClickHouse user (`CLICKHOUSE_RQL_USER`) with a
   row policy on `project_id`, set per query. The user can SELECT the views of the database `rql`
   and the telemetry tables they read, and nothing else; its profile fixes `readonly = 1`, the
   timeout, the result cap and the settings of the RQL printer. The policy reads two custom
   settings, `SQL_rql_project_id` and `SQL_rql_project_key`, the only ones the user can change. The
   key is needed because a read-only user that may change a setting may also change it in the
   query's own `SETTINGS` clause: the policy also asks that the key is the hash of a secret and the
   project, and the secret (derived from `CLICKHOUSE_RQL_PASSWORD`) is in the policy, which the user
   cannot read, and in the executor. The key test reads settings only, so it runs once per query.
   A query without the settings fails (`UNKNOWN_SETTING`); a query that names another project in
   its own `SETTINGS` reads no row. The proof is `web/src/lib/synthesis/rql/tests/clickhouse-isolation.integration.test.ts`
   (RTL-2167).

### Settings

`telemetry.clickhouse` in `web/src/config.ts`:

| Setting | Environment | Default | Meaning |
| --- | --- | --- | --- |
| `url` | `CLICKHOUSE_URL` | unset | The HTTP interface, e.g. `http://localhost:8123`. Required since 2026-12-14: the app does not start without it. |
| `user` | `CLICKHOUSE_USER` | unset (`default`) | The login. |
| `password` | `CLICKHOUSE_PASSWORD` | unset | Its password. |
| `database` | `CLICKHOUSE_DATABASE` | `ratel` | The database of the telemetry tables. The runner creates it. |
| `cluster` | `CLICKHOUSE_CLUSTER` | unset | Set: tables are `Replicated*` and DDL runs `ON CLUSTER`. |
| `requestTimeoutMs` | `CLICKHOUSE_REQUEST_TIMEOUT_MS` | `30000` | The timeout of one request. |
| `rqlUser` | `CLICKHOUSE_RQL_USER` | `ratel_rql` | The user of RQL: the migration creates it, read-only, one project per query. |
| `rqlPassword` | `CLICKHOUSE_RQL_PASSWORD` | unset | Its password; the project keys of the row policies come from it. Unset: RQL does not run. |

`reads` (`CLICKHOUSE_READS`) and `only` (`CLICKHOUSE_ONLY`) are removed (amendment 2026-12-15).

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
when a URL is set. `pnpm --filter @ratel/platform migrate` (`web/scripts/migrate.mts`) does the
same for operators and deploys that migrate as a separate step.

A failed ClickHouse migration does not stop a deploy (amended 2026-12-11, after a ClickHouse
fault stopped the staging deploys on 2026-12-10). Postgres is the record, so the app can run
without ClickHouse:

- A Postgres migration error still exits with an error, and ClickHouse is not migrated.
- A ClickHouse migration error is logged as `clickhouse_migration_failed`, with the file and the
  error text. The later ClickHouse migrations wait for the next deploy, and the step succeeds
  (`runMigrationStep` in `migrate.ts`).
- The app uses ClickHouse only when the journal of each migration folder holds every file of that
  folder (`readiness.ts`, `readiness-state.ts`). Each process checks at its start, and checks again
  at most once a minute while the journals are not complete. Until then, there is no dual write and
  no copy step, the RQL switches are off (RQL answers from Postgres), and
  `get_clickhouse_sync_status` names the missing files.

### The trace reads (stage 5)

The trace list, the trace page, the span list, the facets, the aggregates and the KPIs
(`web/src/lib/synthesis/traces/queries.ts`) keep their functions and their MCP operations. With a
ClickHouse URL and `reads` = `clickhouse`, each one runs its twin in `synthesis/traces/clickhouse/`
on `spans`, `logs` and `traces` (with `FINAL`); otherwise it reads Postgres as before.

- The task filter of the trace filters reads `trace_tasks`, so no read joins back to Postgres. The
  ingest diagnostics read the newest event from Postgres and the newest span from ClickHouse.
- Since 2026-12-15 the readers have no Postgres path, and the tests that compared both stores are
  gone (`withTelemetryReads` is removed).
- The widgets of the metric catalog (the metric form, the map, the flows, the step flows, the
  funnels and the group-by values), the trace-signal facts (roots, tool naming, run steps, partial
  readings, inferred tools, replies) and the single readers of the views (home counts, a session's
  runs, a turn's traces) take the same switch (`platform/clickhouse/read-store.ts`). A read that
  joins a Postgres table (`trace_events`, `events`, `event_metrics`) takes the ids or the rows
  from ClickHouse and joins in Postgres. An analysis read stays in Postgres while the edition's
  analysis filter filters the project. The metric form keeps its compiler: dashboards and alerts
  already store the form as RQL text, and `query_monitoring`, the evals and a stored widget of
  kind `metric` need the sample counts the text does not give, so it has a ClickHouse twin.

### Local and CI

`docker-compose.clickhouse.yml` adds a ClickHouse server (`clickhouse/clickhouse-server:25.8`, an
LTS release) next to Postgres and gives `web` and `worker` its URL:

    docker compose -f docker-compose.yml -f docker-compose.clickhouse.yml up -d --wait

It stays an overlay, as Kafka is, until ClickHouse is required (stage 6). Then the service moves
into `docker-compose.yml`, and `install.sh` and the cloud-init of `deploy/terraform/` start it.

Since 2026-12-14 ClickHouse is required: the service is in `docker-compose.yml`, the overlay file
is removed, and a server does not start without `telemetry.clickhouse.url`.

The CI job `clickhouse` runs the ClickHouse tests against a service container and is in the needs
of `ci-gate`.

### Benchmark

Not done. With a two-day deadline, the owner chose the table keys of the plan without a
measurement (2026-12-10). The gain is measured on staging when RQL runs on ClickHouse (stage 4).
Staging, 2026-12-11 (one t4g.medium node, 4 GB: production figures are at least these):

- Compression: the telemetry tables take 6.6 GB in Postgres (with indexes) and 4.3 GB on the
  ClickHouse disk (1.5×). 36% of the ClickHouse rows are versions that the merges have not dropped yet;
  merged, the ratio is about 2.4×. `spans` takes the most (codec 1.4×: its attributes are kept as a
  map and as JSON). So a 250 GB production replica holds 375 to 600 GB of Postgres telemetry.
- Backfill: 2,690,626 rows of 21 projects, about 375 rows/s with the 20 s drain step (349 rows/s
  in one 6.5-minute drain, about 800 rows/s for one project alone).

## The tables

`web/src/lib/platform/clickhouse/migrations/0001` to `0008` create them, empty; `0009` adds the
skip index on the row id of `spans` and `logs`. Each one is
`ReplacingMergeTree(version, is_deleted)` with `version UInt64` and `is_deleted UInt8`.

- Times are `DateTime64(6, 'UTC')`, integers are `Int64`, and lists are `Array(String)`.
- Fractional numbers are `Float64`. Money is `Decimal(18, 6)`, so sums stay exact.
- `attributes` and `properties` are `Map(String, String)`. `spans` also keeps the attributes as
  JSON text (`attributes_json`), because a string map loses the value types.
- A column that can be null in Postgres is `Nullable`. A key column is never `Nullable`: there,
  an empty string stands for "none".
- Ids (projects, scorers, rows) are `String`.

| Table | From (Postgres) | Order key | Partition | Skip index |
| --- | --- | --- | --- | --- |
| `spans` | `otel_spans` | `(project_id, toDate(started_at), trace_id, span_id)` | month of `started_at` | bloom filter `id` |
| `traces` | `otel_trace_summaries` | `(project_id, trace_id)` | none: a late root span moves the start | minmax `started_at` |
| `logs` | `otel_logs` | `(project_id, toDate(occurred_at), trace_id, id)` | month of `occurred_at` | bloom filter `id` |
| `scores` | `trace_scores` | `(project_id, toDate(trace_started_at), scorer_id, trace_id)` | month of `trace_started_at` | – |
| `scorers` | `trace_scorers` | `(project_id, scorer_id)` | none | minmax `updated_at` |
| `model_calls` | `events` joined to `event_metrics` | `(project_id, dedupe_hash)` | none | minmax `occurred_at` |
| `tool_calls` | `trace_events` of type `invoke_end` / `invoke_error` with a tool | `(project_id, id)` | none | minmax `occurred_at` |
| `trace_tasks` | the turn ledger (`trace_turns`, `trace_turn_steps`) | `(project_id, trace_id)` | none | minmax `trace_started_at` |
| `trace_events` | `trace_events`, every row, `payload` as JSON text | `(project_id, id)` | none: a rewrite moves the time | minmax `event_time` |
| `trace_event_hits` | `trace_event_hits`, with its event's time | `(project_id, trace_event_id, rank)` | none | minmax `event_time` |
| `project_names` | `projects`, with the organization's name from the session port | `project_id` | none | – |

A row whose key changes (a span whose start moves to another day) is a new row: the writer
deletes the old one (`is_deleted = 1`). `model_calls.dedupe_hash` is the event id when the call
has no hash.

Added 2026-12-16 (RTL-2348): `project_names`, so that the people who run the deployment can group
the telemetry by customer without access to Postgres. A drain step writes the whole list once an
hour. RQL has no grant on it: it names every organization of the deployment.

Amended 2026-12-12 (RTL-2227), after production measured the cleanup and the reconcile on
2026-12-11:

- The cleanup of moved rows read the whole project with `FINAL` on each write: `id` is not in the
  sorting key. In the backfill it ran 11,372 times and used 53,662 s of query time. Now a
  bloom-filter skip index on `spans.id` and `logs.id` (`0009_id_index`, false-positive rate
  0.0001, because one lookup holds up to 1,000 ids) finds the stored rows of a write's ids, read
  without `FINAL`. A delete row is written only for a sorting key that really moved; a write that
  moved nothing writes none. A start that moves inside its day keeps its sorting key.
- The reconcile counted Postgres first. A project that sends data all the time had more rows in
  ClickHouse by the time it was counted, and each hourly run copied that day again. Now it counts
  ClickHouse first, compares only rows received more than 5 minutes ago where the table has a
  receipt column (`spans`, `logs`, `model_calls`, `tool_calls`), and counts a differing day
  once more before it repairs it.
- Amended 2026-12-13: the Postgres count of a large project's spans, from 1970 and also of two
  days, passed the statement timeout on 2026-12-12. Postgres now counts spans and logs one day
  per statement, only on the days that have rows, and the spans' count reads an index with
  `received_at` (migration `0147`).
- Amended 2026-12-14 (RTL-2264): `trace_events` and `trace_event_hits` hold every row of their
  Postgres tables, by the same dual write, backfill and reconcile (migration `0013_trace_events`).
  An event's time can change (a rewrite in place), so it is not in the sorting key. Nothing reads
  them yet; Postgres stays the record.

### Where each RQL column comes from

The columns of the RQL tables (`web/src/lib/synthesis/rql/domain/catalog.ts`, views up to
migration `0123`) and the ClickHouse column that serves each one. "Join" means the RQL read side
joins the table named, on `(project_id, trace_id)`, in place of today's subquery per row.

| RQL table | RQL column | ClickHouse |
| --- | --- | --- |
| `events` | `trace_id`, `span_id`, `parent_span_id`, `name`, `started_at`, `ended_at`, `duration_ms`, `service_name`, `model`, `input_tokens`, `output_tokens`, `cached_tokens`, `reasoning_tokens`, `cost_usd`, `mcp_server`, `experiment_name`, `experiment_arm`, `session_id`, `attributes`, `properties` | `spans`, same name |
| `events` | `type` | `spans.span_class`, `spans.operation_name` (the same `CASE`) |
| `events` | `status` | `spans.status_code` (1 ok, 2 error, else unset) |
| `events` | `operation`, `provider`, `agent`, `caller_agent`, `user_id` | `spans.operation_name`, `provider_name`, `agent_key`, `caller_agent_key`, `end_user_id` |
| `events` | `tools` | join `traces.tools` |
| `events` | `tasks` | join `trace_tasks.tasks` |
| `events` | `cache_write_tokens`, `finish_reason` | join `model_calls` on `(project_id, trace_id, span_id)`, first by `received_at` |
| `traces` | `trace_id`, `started_at`, `duration_ms`, `has_error`, `root_error`, `input_tokens`, `output_tokens`, `cost_usd`, `models`, `tools`, `agents`, `mcp_servers`, `service_name`, `environment`, `geo_country`, `session_id`, `properties`, `tool_calls`, `llm_calls`, `first_input_tokens`, `idle_ms`, `max_gap_ms`, `finish_reason`, `ttft_ms` | `traces`, same name |
| `traces` | `user_id`, `known_at` | `traces.end_user_id`, `traces.updated_at` |
| `traces` | `tasks` | join `trace_tasks.tasks` |
| `sessions`, `users` | `trace_id`, `session_id`, `user_id`, `started_at`, `duration_ms`, `has_error`, `input_tokens`, `output_tokens`, `cost_usd` | `traces` (`user_id` is `end_user_id`), with `session_id` / `end_user_id` not null |
| `scores` | `scorer_id`, `trace_id`, `value`, `passed`, `confidence`, `scored_at`, `trace_started_at` | `scores`, same name |
| `scores` | `scorer`, `scorer_kind` | join `scorers.name`, `scorers.kind` on `(project_id, scorer_id)` |
| `scores` | `session_id`, `user_id`, `service_name`, `environment`, `models`, `tools`, `agents`, `mcp_servers`, `properties`, `trace_has_error`, `trace_input_tokens`, `trace_output_tokens`, `trace_cost_usd` | left join `traces` (`end_user_id`, `has_error`, `input_tokens`, `output_tokens`, `cost_usd`) |
| `scores` | `tasks` | join `trace_tasks.tasks` |
| `prompts` | `occurred_at`, `provider`, `model`, `input_tokens`, `output_tokens`, `cost_usd`, `latency_ms`, `skills_tokens`, `tools_tokens`, `history_tokens`, `memory_tokens`, `user_input_tokens` | `model_calls`, same name (the token counts and cost of `event_metrics`) |
| `prompts` | `context_tokens` | the sum of the five `*_tokens` columns of `model_calls` |
| `tool_calls` | `tool`, `status`, `duration_ms`, `occurred_at`, `source`, `trace_id`, `span_id`, `mcp_server`, `session_id`, `environment` | `tool_calls`, same name (the writer maps `type`, `took_ms`, `ingest_source` and `server`) |
| `tool_calls` | `known_at`, `user_id` | `tool_calls.received_at`, `tool_calls.end_user_id` |

### The first readers of stage 5: the Overview map and the Agents page

Amended 2026-12-13 (RTL-17, RTL-18). The Overview map reads ClickHouse whenever the deployment
can read it (`CLICKHOUSE_URL` and complete telemetry migrations, `clickHouseReadyForReads`): the
agents activity (the list, the handoffs, the runs per day and the environments, also for the
Agents page and `list_agents`), the MCP servers and the calls of each agent to each server.
Without a ready ClickHouse (the open-source and self-hosted installs), these reads stay on
Postgres, and a ClickHouse read that fails answers from Postgres
(`views/project-entities/store-choice.ts`). With ClickHouse ready, the map reads no telemetry table
of Postgres.

The rollout first had two feature switches: one for the ClickHouse read and one for a shadow mode
that also read a 10% sample from the other store and logged a difference. Production ran with both
on, then the switches and the shadow mode were removed: the read is always on when ClickHouse is
ready.

- One scan of `spans FINAL` gives the list, the runs per day and the handoffs; `traces FINAL` gives
  the environments and the environment filter. `FINAL` was 3 times faster than a `GROUP BY` of the
  span key with `argMax`. The `error.type` rule reads `attributes.keys`, not the values: that is
  most of the read.
- The calls per agent and server pair the client and server records of each call. Each step stays
  inside one trace and one server, so the read is one scan with window functions, not the
  self-joins of Postgres: a ClickHouse CTE runs again at each use. A call's parent span is read
  only for the calls that name no agent, from the traces' spans that started at most a day before
  the window.
- The process's own client reads, scoped to one project in each `WHERE`, not the RQL user.
- Measured locally on ClickHouse 25.8, 2.5 million agent spans of one project in 7 days (28
  attribute keys each, 262,000 MCP calls with both sides) and 3 million spans of other projects.
  The whole map (the three reads one after another): 1.7 s warm on 4 CPUs and 16 GB (the
  production node), 4.6 s on 2 CPUs and 4 GB, 0.9 s with no limit. `FINAL` reads every column of
  the window's spans, and reading a value of `attributes` reads the whole map: that is most of the
  time. A materialized column for `error.type` and `gen_ai.tool.name` would remove it (a migration,
  not done).

Amended 2026-12-14 ([ADR 0029](0029-agent-run-rollup.md)): the agents activity reads a run rollup
(`agent_run_rollup`, built from `spans FINAL`) and the spans of only the traces that need them, and
the failure rule is the column `spans.is_error`.

## Amendment 2026-12-14: ClickHouse as the only store of trace data (decision postgres-removed)

Postgres stops being the record of the trace data. A deployment setting makes ClickHouse the only
store of six tables; Postgres keeps the rest. This replaces "Postgres stays the record" above and
"`trace_events` stays in Postgres" of RTL-2264, for a deployment with the setting on.

### The three states of a deployment

| State | Settings | Writes | Reads |
| --- | --- | --- | --- |
| Postgres only | no `CLICKHOUSE_URL` | Postgres | Postgres |
| Both stores | `CLICKHOUSE_URL`, `CLICKHOUSE_ONLY` unset | Postgres, then ClickHouse (the dual write) | ClickHouse (`CLICKHOUSE_READS=clickhouse`, the default), or Postgres (`CLICKHOUSE_READS=postgres`) |
| ClickHouse only | `CLICKHOUSE_URL` and `CLICKHOUSE_ONLY=1` (`telemetry.clickhouse.only`) | ClickHouse, for the six tables below | ClickHouse |

The setting is a deploy value, not a feature flag: one deployment has one state. `CLICKHOUSE_ONLY`
without `CLICKHOUSE_URL` stops the start. With the setting on, a failed ClickHouse migration fails
`scripts/migrate.mts` and the boot.

### The six tables (decision events-move)

With the setting on, these Postgres tables get no new row. The write sites build each ClickHouse
row from the values they hold and write it directly (`writeClickHouseRows`, `only.ts`).

| Postgres table | ClickHouse table | ClickHouse order key |
| --- | --- | --- |
| `otel_spans` | `spans` | `(project_id, toDate(started_at), trace_id, span_id)` |
| `otel_logs` | `logs` | `(project_id, toDate(occurred_at), trace_id, id)` |
| `otel_trace_summaries` | `traces` | `(project_id, trace_id)` |
| `trace_scores` | `scores` | `(project_id, toDate(trace_started_at), scorer_id, trace_id)` |
| `trace_events` | `trace_events` (new, migration `0013_trace_events`) | `(project_id, id)` |
| `trace_event_hits` | `trace_event_hits` (new, migration `0013_trace_events`) | `(project_id, trace_event_id, rank)` |

The two new tables keep every column of their Postgres tables. `trace_events.payload` is JSON text,
and `event_time` is `coalesce(occurred_at, received_at)`. `trace_event_hits` also holds its event's
`event_time`, `received_at` and `ingest_source`.

### What stays in Postgres

- The turn ledger (`trace_turns`, `trace_turn_steps`). A read that joins the ledger with events or
  summaries reads the ids from Postgres and the rows from ClickHouse. It sends them to Postgres as
  one `jsonb` parameter per 1,000 rows (`MAX_IDS_PER_PARAM`, RTL-2286).
- The readings (the L4 module `readings`, [ADR-0004](0004-layered-core-and-module-ownership.md)).
- `trace_event_rejects`.
- The scorer settings (`trace_scorers`).
- All data that is not trace data, as in decision 1.

The six Postgres tables stay in the schema, empty for new rows. A deployment that goes back writes
them again, and a self-hoster without ClickHouse uses them as before.

### The failure rules (decision only-failure-rules)

1. The version of a row is `writeVersion()`: the process's wall clock in microseconds, strictly
   increasing in a process.
2. A failed ClickHouse write is tried three times, then logged, counted in
   `telemetry_write_failures`, and thrown. The batch fails and the queue tries it again. A write
   never fails silently.
3. A duplicate is dropped before the write (`storedClickHouseKeys`, the place of Postgres's
   `on conflict do nothing`), and by the order key of the table.
4. The way back: an operator can go back to both stores with no gap in Postgres (below).

### Alerts (decision alerts-follow-store)

An alert rule reads the store of the trace data. With both stores written, an alert's RQL run
stays on Postgres, whatever the switch `rqlClickhouse` says. With the setting on, every checked RQL
run of a table on ClickHouse answers from ClickHouse, an alert's too, and the shadow mode is off
(`chooseRqlEngine`, `synthesis/rql/engine.ts`).

### The way back

`copy_back_project_telemetry` (`platform/clickhouse/copy-back.ts`) copies a project's rows of the
six tables from ClickHouse to Postgres for a range of UTC days. It upserts the live version of each
row, writes nothing when the values are the same, and never deletes. The steps:

1. Deploy without `CLICKHOUSE_ONLY`. New rows go to both stores again.
2. Run `copy_back_project_telemetry` for each project, from the first day with the setting on to
   the day of step 1.
3. Wait until `get_clickhouse_sync_status` shows `copyBack.finishedAt`.
4. Check that the reconcile reports no difference for the range.

A span's or a trace's `properties` comes back as text (a `Map(String, String)` in ClickHouse).

### The switch, for a self-hoster

1. Run the `clickhouse` service of `docker-compose.clickhouse.yml`, and set `CLICKHOUSE_URL` and
   `CLICKHOUSE_RQL_PASSWORD`. The app writes both stores.
2. Backfill: `backfill_project_telemetry` for each project with history, and wait until
   `get_clickhouse_sync_status` shows each backfill done.
3. Check: the reconcile reports no difference, and `get_clickhouse_sync_status` shows complete
   migrations and no failed writes.
4. Set `CLICKHOUSE_ONLY=1` and deploy.

## Amendment 2026-12-15: the Postgres side is removed (stage 6)

The open code has one state: ClickHouse only. The table of "The three states of a deployment",
"The way back" and "The switch, for a self-hoster" above describe the versions before this one.

- **Required.** The app does not start without `telemetry.clickhouse.url` (`CLICKHOUSE_URL`), and
  the error names the setting. `docker-compose.yml` starts ClickHouse;
  `docker-compose.clickhouse.yml` is removed. A failed ClickHouse migration fails
  `scripts/migrate.mts` and the boot (`clickHouseRequired`).
- **Writes.** Each write site builds the ClickHouse rows of the six tables and writes them
  (`writeClickHouseRows`). Nothing writes the six tables to Postgres. The failure rules above stay:
  a failed write is tried three times, counted, and thrown, so the batch fails and the queue tries
  it again. A job that changes stored rows in place copies them to temporary Postgres tables (the
  stage, `synthesis/traces/clickhouse-stage.ts`), changes them there, and writes them back.
  `platform/clickhouse/write-guard.test.ts` refuses any other Postgres write of the six tables.
- **Reads.** Each reader has only its ClickHouse path. RQL has one engine, ClickHouse: the
  Postgres engine, the switch `FF_RQL_CLICKHOUSE`, the shadow mode and the Postgres RQL views and
  role are removed. An alert's RQL run reads ClickHouse. `platform/clickhouse/read-guard.test.ts`
  refuses any Postgres read of the six tables.
- **Removed.** The setting `telemetry.clickhouse.only`, the setting `telemetry.clickhouse.reads`,
  the dual write, the backfill (`backfill_project_telemetry`), the count reconcile, the way back
  (`copy_back_project_telemetry`) and their jobs. `get_clickhouse_sync_status` reports the
  migrations and the failed writes.
- **Kept.** The retention delete and the delete of removed projects (`platform/clickhouse/upkeep.ts`).
  The dual write of the scorer settings (`trace_scorers`), the model calls and the trace tasks,
  whose Postgres tables stay. The drain steps of the agent run rollup
  ([ADR-0029](0029-agent-run-rollup.md)).
- **Not dropped yet (decision drop-later).** This version removes code only. The six tables and
  `telemetry_backfills` stay in Postgres with the rows they had before the switch, and get no new
  row. So do the schema `rql` and the role `ratel_rql`. The Drizzle schema keeps their definitions
  (`platform/db/leftover-trace-tables/schema.ts`, and `trace_scores` in `views/scorers/schema.ts`),
  so that the schema check passes; no code uses them. The foreign keys that pointed at
  `trace_events` are gone already (migration `0152`), because the intent rows of an event that is
  only in ClickHouse must be written.
- **Dropped later.** A later release drops the six tables, `telemetry_backfills`, the schema `rql`
  and the role `ratel_rql`, once this version runs cleanly; there is no fixed wait. It cannot be
  undone. Ratel Cloud takes a manual database snapshot first, and its release tag of that version
  needs the owner's approval.

### Upgrade, for a self-hoster

A version without the backfill cannot copy the history into ClickHouse, and a later version drops
the six tables. So a deployment takes these steps on the last version that has the backfill
(`docs/self-hosting/install.md`, "Upgrade to ClickHouse as the only store"):

1. Add ClickHouse. The app writes both stores.
2. Run `backfill_project_telemetry` for each project.
3. Wait until the backfill is complete for every table: the row counts of `trace_events` and
   `trace_event_hits` in ClickHouse match Postgres for each project, not only the spans.
4. Turn on `telemetry.clickhouse.only`.
5. Run for a day.
6. Dump Postgres.
7. Upgrade. The six tables stay in Postgres until a later release drops them, but no code reads
   or writes them. To go back to Postgres, use the copy back before this step, not after: the
   version without the Postgres side has none.

## Consequences

- A deployment runs one more service. Until stage 6 it is optional; after, each deployment needs it
  (amendment 2026-12-15).
- Two stores hold telemetry during stages 2 to 5. Postgres stays the source of truth until RQL and
  the other readers are moved and checked.
- A table change is a new numbered file. An applied file is never edited.
- `FINAL` makes a read merge versions at query time. Reads that can accept a duplicate row skip it.
- The isolation of RQL moves from the Postgres role and views to a ClickHouse user and row policy.

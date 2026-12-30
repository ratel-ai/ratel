# platform/clickhouse

The telemetry store (ADR-0025): the client, the migrations of the telemetry tables, the writes, the
retention and the agent run rollup. ClickHouse is the only store of the trace data. The row for
this folder in `../README.md` describes each file.

## The writes

The trace data (`spans`, `logs`, `traces`, `scores`, `trace_events`, `trace_event_hits` and
`tool_calls`, `ONLY_TABLES` in `only.ts`) has no Postgres row. Each write site builds its rows from
the values it holds (the builder next to each writer: `buildSpanRow`, `buildLogRow`,
`buildTraceRow`, `buildScoreRow`, `buildTraceEventRow`, …) and writes them with
`writeClickHouseRows`, inside `withClickHouseWrites` after the work. The version is
`writeVersion()`: the process's wall clock in microseconds, strictly increasing in a process. The
agent run rollup does not read it (its marks take ClickHouse's own time, `nowInBlock64`), and a
build trails by `BUILD_LAG_MS`, far more than the clocks of two hosts differ. A duplicate is found
with `storedClickHouseKeys` before the write (so the counts are those of `on conflict do
nothing`), and the sorting key drops any that two writers send at once. A failed write is tried
three times, then logged (`clickhouse_write_failed`), counted in `telemetry_write_failures`
(`get_clickhouse_sync_status` shows it) and thrown: the batch fails and the queue tries it again.
ClickHouse is required: a server does not start without `CLICKHOUSE_URL`
(`checkClickHouseRequired` in `config.ts`), and a failed ClickHouse migration stops the boot and
`scripts/migrate.mts`.

The tables that stay in Postgres and that RQL and the trace readers join keep a copy in ClickHouse:
`scorers` (from `trace_scorers`), `model_calls` (from `events` and `event_metrics`) and
`trace_tasks` (from the turns). Each write site writes the rows it changed right after its Postgres
commit (`withClickHouseWrites` around the transaction, then `writeClickHouse`,
`writeClickHouseWhere` or `executeAndWrite`). The write reads the rows back from Postgres, so
ClickHouse holds what Postgres committed. A copy that fails three times is logged and counted, and
the caller goes on: the next change of the row writes it again. A read-back of the trace data
throws, as Postgres holds none of it.

## Trace events and their hits

An event's time can change (an SDK event rewrites the legacy row of the same id in place; the
agent-run backfill sets `received_at` again), so the sorting key of `trace_events` is the project
and the id, with no partition by month, as `tool_calls`. A hit is keyed by its event and rank, and
carries its event's time, `received_at` and `ingest_source`, so the retention deletes the hits of
the SDK's own events with them. The consolidation (`ingest/trace-events/clickhouse-only.ts`) reads
the stored events from ClickHouse first: a stored id is not stored again and not counted, an SDK
event rewrites a stored event of another source and keeps its hits, and the OTLP events it replaces
are deleted with their hits and tool calls. `trace_event_rejects`, `tool_usage_counters` and
`intent_graph_runtime_status` stay in Postgres.

## The cleanup of moved rows

A span or a log whose sorting key moves (its start on another day) is a new row in ClickHouse; the
write deletes the one under the old key (`deleteMovedClickHouseRows`). `id` is not in the sorting
key, so before RTL-2227 this read the whole project with `FINAL` on each write (in the production
backfill of 2026-12-11: 11,372 calls, 53,662 s, a median of 2.5 s). Now a bloom-filter skip index
on `id` (`migrations/0009_id_index.sql`) finds the stored versions of the write's ids, read without
`FINAL` and grouped by sorting key. A delete row is written only for a live key that differs from
the row's key now; a write that moved nothing writes none, and a start that moves inside its day
keeps its key. The index has a false-positive rate of 0.0001 because one lookup holds up to 1,000
ids: at 0.01 nearly every granule matched one of them. On 2 M spans of one project, a lookup of
1,000 ids of one day read 246 k rows (2.1 M with `FINAL` before), and a lookup of 10 ids read 10
granules.

## The stored-span check

Before it stores the spans of a batch, `insertOtelSpans` asks which of their ids are stored
(`storedClickHouseKeys`: `FROM spans FINAL WHERE project_id = ? AND id IN (...)`), the place of
`ON CONFLICT DO NOTHING`. The index of `id` alone does not make this read cheap. With `FINAL`,
ClickHouse by default (`use_skip_indexes_if_final_exact_mode = 1`) adds back every granule whose
sorting-key range meets the range of a granule the index found, to see a newer version of the row
there. A stored batch is a small part of one granule, and its range is as wide as its spans are
apart, so the read came back to every granule of the project (in production: 24 of 6,034 granules
after the index, 6,034 after the step `PrimaryKeyExpand`, a median of 2.0 s for each record).

The check sends `use_skip_indexes_if_final_exact_mode = 0` (`ID_INDEX_UNDER_FINAL` in `only.ts`),
so it reads only the granules the index found (0.14 to 0.23 s for the same read). This is safe
because every version of a span has the same `id`, so the index keeps or skips all of them
together:

- the id is derived from the sorting key: `otelSpanRowId` hashes the project, the trace id and
  the span id, and the sorting key is `(project_id, toDate(started_at), trace_id, span_id)`;
- a rewrite (`onConflict: "update"`, the reanalysis stage) writes the stored id again;
- a delete row is a copy of the stored row with `is_deleted = 1` (`deleteClickHouseRows`,
  `deleteMovedClickHouseRows`), so a deleted span and a span whose start moved to another day
  carry the id under each of their keys.

Only this read on `spans` has the setting. The checks on `logs` and `scores` use the same function
without it: their safety is not checked. A new read may use it only when the filtered column is
the same in every version of a row. ClickHouse knows the setting from 25.5 and an older server
refuses the query; the compose file and CI run 25.8. `stored-span-check.integration.test.ts`
holds the proof: the granules read with and without the setting, and the same answer for a span
with several versions, a deleted span, a moved span and an unknown one.

## Reads right after a write

Some reads look for a row the same batch wrote a moment before (a log joined to its span). The one
rule for this is `readAfterWriteSettings`: on a cluster, each write waits for every replica of the
shard (`insert_quorum` = the replica count), so a read on any replica sees it. A replica that is
down or behind fails the write, and the queue tries the batch again. A failed quorum can leave the
row on one replica: the next try finds it stored. `select_sequential_consistency` is not used:
after a failed quorum it returned no row for writes that were confirmed.
`read-after-write.integration.test.ts` runs on two replicas (`test-cluster/docker-compose.yml`; run
it with `--test-force-exit`). Migration `0015_scores_judge_reads` stores what
the judge read for each score. Migration `0014_logs_attributes_json` stores the jsonb text of a
log's attributes, so a read gives their types back (the Map holds text only).

## Jobs that change stored rows in place

The summary sweep, a reprice and the backfills of span and trace columns run on a stage
(`synthesis/traces/clickhouse-stage.ts`): temporary Postgres tables that hold the ClickHouse rows
they touch, dropped at the commit. While a stage is open (`runWithStagedTables`), `writeClickHouse`
of `spans` and `traces` is allowed and waits: the stage writes the rows that changed when it ends.
The summary sweep trails by at least 60 s (`CLICKHOUSE_VISIBILITY_LAG_MS`).
`stage-jobs.integration.test.ts` compares the rows each job leaves with a snapshot recorded when
Postgres still held the trace data and both stores gave the same rows.

## Retention and removed projects

`upkeep.ts`: each module registers its tables (`registerTelemetryTable`: the table, its retention
and what runs after it). The drain step `clickhouse_retention` deletes, once a day, the rows past
each table's retention outside the projects on hold (`deleteExpired`), and
`clickhouse_project_deletes` deletes the rows of each project deleted in Postgres
(`telemetry_project_deletes`). `telemetry_copy_runs` holds when each periodic run last ran.

## The agent run rollup

`agent-run-rollup.ts` and migration `0011_agent_run_rollup` (ADR-0029): `agent_run_rollup` holds,
per project, UTC day and trace, the runs of the trace's agent spans (one tuple per agent), built
from `spans FINAL`, so the agents activity reads one row per trace-day in place of each span. The
view `agent_run_rollup_marks` writes a mark (`agent_run_marks`) for each trace-day of each write to
`spans`. A build's version is the time of its read minus the build lag (2 minutes), so it stands
only for the marks whose spans it saw; a trace-day whose mark is newer is read from the spans
(`markedTraceDays`). The view `agent_run_rollup_queue_feed` queues each mark; the drain step
`clickhouse_agent_run_rollup` builds the queued marks (`buildQueuedAgentRuns`) and keeps its place
in `telemetry_copy_runs` (`agent_run_rollup_build`). A `DELETE FROM` reaches no view: the retention
marks the trace-days that lost an agent span (`afterRetention` of the spans table), and the delete of
a project deletes its builds and marks. The drain step `clickhouse_agent_run_prune` deletes, once a
day, the marks older than their build and the builds with no runs and no mark
(`pruneAgentRunRollup`). The days written before the migration are built by the operator
(`scripts/build-agent-run-rollup.mts --apply`), which records the coverage after each day; a read
whose window starts before the coverage reads the spans. The migration covers all time when `spans`
is empty (a new install).

## Migrations

`runMigrationStep` (`migrate.ts`) runs the Postgres migrations, then the ClickHouse ones. The app's
boot and `scripts/migrate.mts` pass `clickHouseRequired`: a ClickHouse error is logged as
`clickhouse_migration_failed` and then fails the step, as a Postgres error does. The gate
`clickHouseWritesEnabled` reads `readiness-state.ts`: ClickHouse is written only when each journal
holds every file of its folder. `readiness.ts` checks at the start of a process, and again at most
once a minute while it is not complete. The test is
`synthesis/rql/tests/clickhouse-readiness.integration.test.ts`.

## Tests

They need `TEST_CLICKHOUSE_URL`: `test-support.ts` is the one shared way for the web suite to get a
ClickHouse, and every CI job that runs web tests starts a fresh `clickhouse-server:25.8-alpine`
(`platform-test`, `kafka-ingest`, `clickhouse`, the nightly run). On a laptop, `docker compose up -d
clickhouse` and `TEST_CLICKHOUSE_URL=http://ratel:ratel@localhost:8123`. Without it they skip on a
laptop and fail in CI (`clickHouseSkip`). `seed/test-support.ts` writes test rows through the
builders; `test-rows.ts` reads and changes them.

- `write.test.ts`: the copy without a server (no URL, the wait for the commit, the retries, and the
  cleanup of moved rows: no `FINAL`, no delete row when nothing moved).
- `trace-writes.integration.test.ts`: the write sites of spans, logs, experiment logs and scores
  with the counts of `on conflict do nothing`, a moved span, each ingest way (direct, Postgres
  queue, Kafka), ClickHouse stopped (the batch fails and is stored once on the next try), the
  read-back that throws, the retention and project deletes, and the marks of the rollup.
- `clickhouse-write-calls.integration.test.ts`: model calls and task lists through their ingest and
  ledger writes, a replay delete, and the tool calls of the consolidation.
- `ingest-reads.integration.test.ts`: a log and its span sent in two batches, a replay in mode FILL,
  and the previews of a session key and of a decision, against a snapshot.
- `stage-jobs.integration.test.ts`: the jobs on a stage, against a snapshot.
- `agent-run-rollup.integration.test.ts`: the marks of each write (a version, a move, a delete),
  the build step and its lag, the build of old days and its coverage, the retention, the prune (also
  of thousands of rows) and the delete of a project.
- `tables.integration.test.ts`: the tables of the migrations (and the rollup's), and the `id` index
  (run twice; with a cluster when `TEST_CLICKHOUSE_CLUSTER` names one with Keeper and the `{shard}`
  and `{replica}` macros, which the CI server has not).
- `write-guard.test.ts`: fails when code writes a copied table's Postgres source without a
  ClickHouse write or a `// clickhouse-write: <why>` comment, and when code writes one of the six
  Postgres trace tables, except on a stage.
- `read-guard.test.ts`: fails when a file of `web/src`, `web/scripts` or the edition reads one of
  the six Postgres trace tables, unless `ALLOWED` names the file with the reason.

The CI job `clickhouse` (shard 1) also runs the app: `.claude/skills/verify/verify.sh --no-browser`
migrates, seeds through the OTLP route, drains, waits for the summary sweep, reads through MCP (RQL
on ClickHouse), and fails unless the six Postgres trace tables are dropped or empty.

## Known limits

- Two batches that carry the same span and run at the same time can count its usage twice. Each
  looks for the span in ClickHouse before its write, both find none, and both count it. The sorting
  key keeps one row.
- On a cluster, one replica that is down fails every write until it is back (`insert_quorum` is
  every replica). A write that timed out can leave its row on one replica: the next try finds it
  stored and does not count it again.

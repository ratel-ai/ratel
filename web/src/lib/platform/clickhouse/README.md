# platform/clickhouse

The telemetry store (ADR-0025): the client, the migrations of the ten telemetry tables, the dual
write from each Postgres write site, the backfill, the reconcile and the retention. The row for this
folder in `../README.md` describes each file.

## The dual write

Each write site writes the rows it changed to ClickHouse right after its Postgres commit
(`withClickHouseWrites` around the transaction, then `writeClickHouse`, `writeClickHouseWhere` or
`executeAndWrite`). The write reads the rows back from Postgres, so ClickHouse holds what Postgres
committed. A write that fails three times is logged (`clickhouse_write_failed`) and counted in
`telemetry_write_failures` (`get_clickhouse_sync_status` shows it); Postgres keeps the rows.
ClickHouse is required: a server does not start without `CLICKHOUSE_URL` (`checkClickHouseRequired` in `config.ts`). Scripts and tests without it write nothing and never load the driver.

## What the reconcile finds

The reconcile compares **counts only**: the rows per project, table and UTC day in each store. It
finds a missing or an extra row, and it backfills that project-day again. It does not find a row
whose values differ. So a failed write of a change to a stored row (a new cost, attributes or
properties) needs a backfill of that project (`backfill_project_telemetry`), or the next change of
the row. The tests of each write site are the check that a change in place reaches ClickHouse.

The counts must not differ only because rows arrive while the reconcile counts (RTL-2227: in
production on 2026-12-11 a busy project had 26 to 49 more spans in ClickHouse each hour, and each
run copied that day again). So it counts ClickHouse first: the dual write follows the Postgres
commit, so a row that arrives between the counts is in Postgres, never only in ClickHouse. A table
with a `receivedColumn` (`spans`, `logs`, `model_calls`, `tool_calls`, `trace_events`,
`trace_event_hits`) compares only rows
received more than 5 minutes ago (`RECONCILE_SETTLE_MS`). A day that differs is counted once more
before the repair; a difference that is gone then (a dual write that landed, a span written again)
is none. `traces`, `scores` and `scorers` have no receipt time that stays, so they rely on the
order and the second count.

Each table counts its Postgres days (`pgDays`) by the time its copy writes to the ClickHouse day
column. A model call is on the day of its metrics' event time, then of its event. In staging on
2026-12-11, 256 calls had an event time past midnight of their event: the reconcile counted them
on the event's day, and each of those days differed after every repair.

Postgres counts `spans` and `logs` one UTC day per statement, only on the days that have rows of
the project: an index probe (`pgNextDay`) finds the next such day. So a row with a start from a
wrong clock, decades back, costs two statements, not a count of each day between. In production on
2026-12-12, one count of a large project's spans from 1970, and also of its last two days, read
each span row for its `received_at` and passed the 115 s statement timeout. Now the spans' count
is an index-only scan of `otel_spans_project_started_received_idx` (migration `0147`): it reads a
span row only on a page that the visibility map does not show as all-visible, which can be many
pages of the newest day. The logs' count still reads each log row, one day per statement.
ClickHouse counts the whole window in one query.

## Trace events and their hits

`trace_events` and `trace_event_hits` (migration `0013_trace_events`, RTL-2264) hold every row of
their Postgres tables; nothing reads them yet, and Postgres stays the record. An event's time can
change (an SDK event rewrites the legacy row of the same id in place; the agent-run backfill sets
`received_at` again), so the sorting key is the project and the id, with no partition by month, as
`tool_calls`. A hit is keyed by its event and rank, and carries its event's time, `received_at`
and `ingest_source`, so the backfill and the reconcile go by day and the retention deletes the hits
of the SDK's own events with them. The write key of a hit is its event's id: one write syncs all
the hits of an event. A deleted event deletes its hits and its tool call too (the reader's
`cascade`). Postgres counts the events one day per statement, a branch per `ingest_source`, so
each branch is a range scan of `trace_events_project_ingest_time_idx`; it counts the hits from the
searches of the day (`trace_events_project_type_time_idx`).

## The cleanup of moved rows

A span or a log whose sorting key moves (its start on another day) is a new row in ClickHouse;
the write deletes the one under the old key (`deleteMovedClickHouseRows`). `id` is not in the
sorting key, so before RTL-2227 this read the whole project with `FINAL` on each write (in the
production backfill of 2026-12-11: 11,372 calls, 53,662 s, a median of 2.5 s). Now a bloom-filter
skip index on `id` (`migrations/0009_id_index.sql`) finds the stored versions of the write's ids,
read without `FINAL` and grouped by sorting key. A delete row is written only for a live key that
differs from the row's key now; a write that moved nothing writes none, and a start that moves
inside its day keeps its key. The index has a false-positive rate of 0.0001 because one lookup
holds up to 1,000 ids: at 0.01 nearly every granule matched one of them. On 2 M spans of one
project, a lookup of 1,000 ids of one day read 246 k rows (2.1 M with `FINAL` before), and a
lookup of 10 ids read 10 granules.

## Each drain step has a time budget

A drain runs the steps of `register.ts` one after another, so a step that does not end stops the
others. The backfill step and the reconcile step each get 20 s (`COPY_STEP_BUDGET_MS`):

- The backfill gives the unfinished projects a day each in turn, and saves the next day after each
  day. A drain or a worker that stops goes on from that day.
- The reconcile repairs a differing day at once only while its budget lasts. After that, the
  project gets a backfill, which the next drains run. It leaves a project with an unfinished
  backfill to that backfill. One process claims a due reconcile (`claimRun`); another skips it.

In staging on 2026-12-11, the first `reconcile_all` after ClickHouse came on repaired every missing
day of every project inside one step. No drain ended for 30 minutes, and the backfills stopped.

## A failed migration does not stop a deploy

`runMigrationStep` (`migrate.ts`) runs the Postgres migrations, then the ClickHouse ones. A
ClickHouse error is logged as `clickhouse_migration_failed` and the step succeeds; a Postgres error
fails it. The gates (`clickHouseWritesEnabled`, `clickHouseReadyForRql`) read
`readiness-state.ts`: ClickHouse is used only when each journal holds every file of its folder.
`readiness.ts` checks at the start of a process, and again at most once a minute while it is not
complete. The test is `synthesis/rql/tests/clickhouse-readiness.integration.test.ts`.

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
is empty (a new install). A write whose mark failed is
repaired like any failed write that the reconcile cannot see: a backfill of the project.

## Tests

They need `TEST_CLICKHOUSE_URL`: `test-support.ts` is the one shared way for the web suite to get a
ClickHouse, and every CI job that runs web tests starts a fresh `clickhouse-server:25.8-alpine`
(`platform-test`, `kafka-ingest`, `clickhouse`, the nightly run). On a laptop, `docker compose up -d
clickhouse` and `TEST_CLICKHOUSE_URL=http://ratel:ratel@localhost:8123`. Without it they skip on a
laptop and fail in CI (`clickHouseSkip`).

- `write.test.ts`: the write itself without a server (no URL, the wait for the commit, the retries,
  and the cleanup of moved rows: no `FINAL`, no delete row when nothing moved).
- `clickhouse-write.integration.test.ts`: the five ingest tables after inserts, changes and deletes,
  each ingest way (direct, Postgres queue, Kafka), a rollback, ClickHouse stopped and the repair by
  the reconcile, no URL, and a span or log whose day changed (exactly one live row).
- `clickhouse-write-calls.integration.test.ts`: model calls, tool calls and task lists through their
  ingest and ledger writes, a replay delete and the consolidation of tool calls.
- `clickhouse-write-sites.integration.test.ts`: each write site that changes telemetry in place, run
  through its own function (reprice, the gen-ai log restate, the reprocess, the property, span
  attribute, session-user and entity-dimension backfills, the property erase, the Site Copilot
  quality seed, the task placement, the sandbox run tasks, the ledger rewrites), with the changed
  columns compared in both stores right after the call. Nothing writes to ClickHouse by hand: rows
  seeded with raw SQL (old rows) are loaded by the backfill. It also covers ClickHouse stopped
  during ingest and the repair by the reconcile, and an update on a day that a running backfill has
  done already.
- `clickhouse-backfill.integration.test.ts`: the backfill, the reconcile (also with rows arriving
  between its counts, a dual write that lands late, and a real missing span), the retention and
  project deletes, and drains right after ClickHouse comes on (six projects, a mocked clock): each drain
  stays in its budget, each backfill goes on from its stored day and reaches `finishedAt`.
- `agent-run-rollup.integration.test.ts`: the marks of each write (a version, a move, a delete),
  the build step and its lag, the build of old days and its coverage, the retention, the prune (also
  of thousands of rows) and the delete of a project.
- `tables.integration.test.ts`: the tables of the migrations (and the rollup's), and the `id` index (run twice; with
  a cluster when `TEST_CLICKHOUSE_CLUSTER` names one with Keeper and the `{shard}` and `{replica}`
  macros, which the CI server has not).
- `write-guard.test.ts`: fails when code writes a written table's Postgres source without a
  ClickHouse write or a `// clickhouse-write: <why>` comment.
- `read-guard.test.ts` (RTL-2252): fails when a file of `web/src`, `web/scripts` or the edition reads
  one of the six tables of decision events-move with no ClickHouse path in the file
  (`telemetryReadClient()`, `onlyReadClient()`, a stage, …), unless `ALLOWED` names the file with
  the reason. A net per file, not per statement.
- `only-readers.integration.test.ts`: the readers that the read guard found (the alert baseline of
  onboarding, the playground's frequent asks, the trace reanalysis, and the figures of the project
  agent's demo, RTL-2289) give on ClickHouse what they give on Postgres.

## ClickHouse as the only store (`only.ts`)

With `telemetry.clickhouse.only` (`CLICKHOUSE_ONLY=1`), `spans`, `logs`, `traces` and `scores` have
no Postgres source rows. Their write sites build each row from the values they hold (the builder next
to each reader; `only.integration.test.ts` shows each builder gives the read-back's ClickHouse row)
and write it with `writeClickHouseRows`. The version is `writeVersion()`: the process's wall clock in
microseconds, strictly increasing in a process. The agent run rollup does not read it (its marks take
ClickHouse's own time, `nowInBlock64`), and a build trails by `BUILD_LAG_MS`, far more than the
clocks of two hosts differ. A duplicate is found with `storedClickHouseKeys` before the write (so the
counts are those of `on conflict do nothing`), and the sorting key drops any that two writers send at
once. A failed write throws after three tries, so the batch fails and the queue tries it again. The
backfill and the reconcile copy only the tables that stay in both stores (`copiedTables`): a copy of
the four tables would delete each ClickHouse row that Postgres lacks.

Trace events joined the setting in RTL-2269: `trace_events`, `trace_event_hits` and `tool_calls`
(whose source is `trace_events`) are in `ONLY_TABLES` too. The consolidation
(`ingest/trace-events/clickhouse-only.ts`) reads the stored events from ClickHouse first: a stored id
is not stored again and not counted, an SDK event rewrites a stored event of another source and
keeps its hits, and the OTLP events it replaces are deleted with their hits and tool calls. It writes
last, inside the Postgres transaction of the batch (`writeClickHouseRows` with `now`): a failed write
rolls back the tool counters and sources of the batch, and the queue tries it again. The retention
of the three tables still runs. `trace_event_rejects`, `tool_usage_counters` and
`intent_graph_runtime_status` stay in Postgres.

The ingest reads stored spans and logs from ClickHouse with the setting on (`onlyReadClient()`; the
reads are in `ingest/otlp/clickhouse-reads.ts` and `ingest/attribute-mappings/clickhouse-reads.ts`),
and the telemetry reads are on ClickHouse (`telemetryReadStore`). Some reads look for a row the same
batch wrote a moment before (a log joined to its span). The one rule for this is
`readAfterWriteSettings`: on a cluster, each write of the setting waits for every replica of the shard
(`insert_quorum` = the replica count), so a read on any replica sees it. A replica that is down or
behind fails the write, and the queue tries the batch again. A failed quorum can leave the row on one
replica: the next try finds it stored. `select_sequential_consistency` is not used: after a failed
quorum it returned no row for writes that were confirmed. `read-after-write.integration.test.ts` runs
on two replicas (`test-cluster/docker-compose.yml`; run it with `--test-force-exit`). Migration
`0014_logs_attributes_json` stores the jsonb text of a log's attributes, so a read gives their types
back (the Map holds text only). With the setting on, a replay in mode REBUILD is refused (it removes
Postgres rows; use FILL) and the dimensions backfill does nothing.

The jobs that change stored spans and summaries in place (the summary sweep, a reprice, the
backfills) run on a stage (`synthesis/traces/clickhouse-stage.ts`): temporary Postgres tables of the
ClickHouse rows they touch. While a stage is open (`runWithStagedTables`), `writeClickHouse` of
`spans` and `traces` is allowed and waits: the stage writes the rows that changed when it ends.
The erase of a trace property pages the traces that hold the key in ClickHouse and erases each page
on a stage. `write-guard.test.ts` holds every insert, update and delete of the four tables to the
setting: a check of `clickHouseOnly()`, a stage, or a `// clickhouse-only: <why>` comment.

The CI job `clickhouse` (shard 1) runs the app with the setting on: `.claude/skills/verify/verify.sh
--clickhouse-only --no-browser` migrates, seeds through the OTLP route, drains, waits for the summary
sweep, reads through MCP (RQL on ClickHouse), and fails unless the six Postgres tables hold 0 rows.

Rollout notes for `CLICKHOUSE_ONLY` (known limits):

- Two batches that carry the same span and run at the same time can count its usage twice. Each
  looks for the span in ClickHouse before its write, both find none, and both count it. The sorting
  key keeps one row. With Postgres, `on conflict do nothing` counts it once.
- On a cluster, one replica that is down fails every write until it is back (`insert_quorum` is
  every replica). A write that timed out can leave its row on one replica: the next try finds it
  stored and does not count it again.
- The summary sweep trails by at least 60 s (`CLICKHOUSE_VISIBILITY_LAG_MS`).
- A replay in mode REBUILD is refused, and the Site Copilot quality seed does not run.

## The way back (`copy-back.ts`)

The reverse of the backfill, for an operator who goes back from ClickHouse as the only store to
both stores. `copy_back_project_telemetry` starts it for a project and a range of UTC days; the
drain step `clickhouse_copy_back` copies a day per drain, newest first, of `spans`, `logs`,
`traces`, `scores`, `trace_events` and `trace_event_hits` into their Postgres tables. It upserts
the live rows, writes nothing when the values are the same, and never deletes. Its state is the row
`copy_back:<project id>` of `telemetry_copy_runs`, shown by `get_clickhouse_sync_status`
(`copyBack`). The steps are in `platform/README.md` ("The way back").

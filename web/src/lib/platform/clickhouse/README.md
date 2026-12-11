# platform/clickhouse

The telemetry store (ADR-0025): the client, the migrations of the eight telemetry tables, the dual
write from each Postgres write site, the backfill, the reconcile and the retention. The row for this
folder in `../README.md` describes each file.

## The dual write

Each write site writes the rows it changed to ClickHouse right after its Postgres commit
(`withClickHouseWrites` around the transaction, then `writeClickHouse`, `writeClickHouseWhere` or
`executeAndWrite`). The write reads the rows back from Postgres, so ClickHouse holds what Postgres
committed. A write that fails three times is logged (`clickhouse_write_failed`) and counted in
`telemetry_write_failures` (`get_clickhouse_sync_status` shows it); Postgres keeps the rows.
Without `CLICKHOUSE_URL` nothing is written and the driver is not loaded.

## What the reconcile finds

The reconcile compares **counts only**: the rows per project, table and UTC day in each store. It
finds a missing or an extra row, and it backfills that project-day again. It does not find a row
whose values differ. So a failed write of a change to a stored row (a new cost, attributes or
properties) needs a backfill of that project (`backfill_project_telemetry`), or the next change of
the row. The tests of each write site are the check that a change in place reaches ClickHouse.

Each table counts its Postgres days (`pgDays`) by the time its copy writes to the ClickHouse day
column. A model call is on the day of its metrics' event time, then of its event. In staging on
2026-12-11, 256 calls had an event time past midnight of their event: the reconcile counted them
on the event's day, and each of those days differed after every repair.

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

## Tests

They need `TEST_CLICKHOUSE_URL` (the CI job `clickhouse` runs `*.test.ts` of this folder against a
fresh `clickhouse-server:25.8-alpine`); without it they skip.

- `write.test.ts`: the write itself without a server (no URL, the wait for the commit, the retries).
- `clickhouse-write.integration.test.ts`: the five ingest tables after inserts, changes and deletes,
  each ingest way (direct, Postgres queue, Kafka), a rollback, ClickHouse stopped and the repair by
  the reconcile, and no URL.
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
- `clickhouse-backfill.integration.test.ts`: the backfill, the reconcile, the retention and project
  deletes, and drains right after ClickHouse comes on (six projects, a mocked clock): each drain
  stays in its budget, each backfill goes on from its stored day and reaches `finishedAt`.
- `write-guard.test.ts`: fails when code writes a written table's Postgres source without a
  ClickHouse write or a `// clickhouse-write: <why>` comment.

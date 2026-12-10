# platform/clickhouse

The telemetry store (ADR-0024): the client, the migrations of the eight telemetry tables, the dual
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
  deletes.
- `write-guard.test.ts`: fails when code writes a written table's Postgres source without a
  ClickHouse write or a `// clickhouse-write: <why>` comment.

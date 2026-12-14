# 29. The agents activity reads a run rollup in ClickHouse

## Status

Accepted 2026-12-14. Builds on [ADR 0025](0025-telemetry-in-clickhouse.md) (stage 5: the agents
activity reads ClickHouse).

## Context

The agents activity (the Overview map, the Agents page and the MCP tool `list_agents`) reads one
scan of `spans FINAL` for the window. In production on 2026-12-13 the map read took 1.2 s at p50 and
5.6 s for a large project (about 2.3 million agent spans in 7 days). Most of the time is the
failure rule: a span failed on status 2 or an `error.type` attribute, and the rule read the keys of
each span's `attributes` map. `FINAL` also merges every version of every span of the window.

The figures must stay exact: runs, failed runs, cost, p95 run latency, the runs per day and the
handoffs, with merged agent keys and the environment filter, as in Postgres. The spans table is a
`ReplacingMergeTree(version, is_deleted)`: a span can be written again (a new version, the same
version again, a delete row), and the retention and project deletes use `DELETE FROM`. A
materialized view sees each inserted block, not the deduplicated table, and sees no `DELETE FROM`.
So an aggregate that a view adds up (a sum of cost, a count of runs) counts a span written twice
twice, and keeps a deleted span.

## Decision

1. **A failure column.** `spans.is_error` is `MATERIALIZED status_code = 2 OR mapContains(attributes,
   'error.type')`. A read of it reads one byte per span. Parts stored before the migration compute it
   when read (from the whole map), until the operator runs `MATERIALIZE COLUMN`. So the span read
   (the fallback) keeps the same rule on the attribute keys, which reads only the keys; the build and
   the rollup read's few spans use the column. `has(attributes.keys, …)` in the column would read
   only the keys too, but then an insert that leaves out `attributes` fails.
2. **A run rollup, built from `spans FINAL`, never summed from blocks.** Two tables, both keyed by
   project, UTC day and trace (the key of `spans` without the span):
   - `agent_run_rollup` (`ReplacingMergeTree(version)`): the builds. A build holds one
     tuple per agent of that trace-day: the first and last span start, the last span end, failed,
     `root_workflow` (one of its spans is a root `invoke_workflow` span), the cost, the callers, and
     the callers of its `invoke_agent` spans with their counts. A run is a workflow's when one of its
     pieces has `root_workflow`, and an agent is a workflow when one of its runs is. Its version is
     the time of its read of `spans FINAL` minus 2 minutes (the build lag). A trace-day with no agent
     span is built with no runs, so its version still counts against its mark.
   - `agent_run_marks` (`ReplacingMergeTree(version)`): the marks. The view `agent_run_rollup_marks`
     writes one for each trace-day of each write to `spans` (a new span, a version, a delete row),
     with the time of the block (`nowInBlock64`) as its version.

   A trace-day is marked when its newest mark is as new as its newest build, or it has no build. So
   a build stands only for the marks written at least 2 minutes before its read: their spans were
   visible to it. The rollup's rows are exact whatever the build step does: a trace-day is either
   built from the deduplicated spans, or marked, and a read reads the spans of a marked one. A slow
   or stopped build step makes reads slower, not wrong. The marks are a table of their own, so a
   merge never drops a build because of a mark.
3. **A build step.** The view `agent_run_rollup_queue_feed` copies each mark to
   `agent_run_rollup_queue` (by the time it was written, 30-day TTL). The drain step
   `clickhouse_agent_run_rollup` builds the queued marks older than the build lag, in chunks of
   about 20,000 (the marks of one insert block are never split), oldest first, in its 20 s budget,
   and keeps its place in `telemetry_copy_runs`.
4. **Coverage.** The views see only writes after the migration. The operator builds the older days
   (`scripts/build-agent-run-rollup.mts --apply`), each day that has spans, newest first, and records
   after each day the time from which every trace-day has a build or a mark
   (`agent_run_rollup_coverage`). A read whose window starts earlier reads the spans, so a window is
   never read from a half-built rollup. A deployment with no span when it migrates (a new install)
   needs no build of old days: the migration records the coverage of all time itself, after it
   made the views, when `spans` is empty.
5. **The read.** A piece (an agent's spans of one trace-day) whose first and last start are in the
   window has all its spans in the window; one whose spans start outside has none. So the read takes
   the built pieces inside the window from the rollup, and reads the spans of the window only for
   the traces that need them: a piece across an edge of the window (a run that goes on over the
   window's start or end), or a marked trace-day. A run's pieces (its days) then group into the run,
   so the p95 and the runs per day are those of whole runs, after merges.

   A first query lists those traces; the read gets the list in its text, so its two parts agree on
   which trace each reads. A mark written after the list does not hide a build (marks are a table of
   their own): the read sees that trace as it was when the list was made, as a read just before that
   write. One case is left: a trace built again in the milliseconds between the list and the read,
   with no mark in the list (only when a write takes longer than the build lag to be visible) and a
   new piece across an edge, misses that piece in that one read. More than 5,000 traces to read from
   the spans (a day written again by the reconcile) falls back to the span read. The list is in the
   query text, not a parameter: a parameter goes in the URL, and a long URL may be refused on the way
   to the server.
6. **Deletes that are not writes.** After the retention of `spans` (rows received before the
   cutoff, outside held projects), each built trace-day that held such an agent span is marked
   again (its `min_received_at` is kept for this). A failure here is logged
   (`clickhouse_retention_upkeep_failed`) and does not stop the retention of the other tables; the
   next day's run marks again. The delete of a project deletes its builds, its marks and its queued
   marks. Once a day the drain step `clickhouse_agent_run_prune` deletes the rows that reads no
   longer need, on days before yesterday: each mark older than its build, then each build with no
   runs and no mark. A read sees the same trace-days before and after. It lists at most 50,000 rows
   of each table, then deletes them by keys written in the query text, 1,000 a statement, without
   waiting (a mutation with a subquery is refused on a replicated table, and a parameter over 128 KiB
   by the server). A run that reaches the limit runs again at the next tick.
7. **A failed write.** The view runs in the insert of `spans`. When the insert of a mark fails, the
   whole insert fails, and the dual write tries it again (three times). When every try fails, the
   write is counted in `telemetry_write_failures`, as any failed write of telemetry. The spans may
   be stored without their mark then; the repair is the same as for a changed span that the
   reconcile cannot see: a backfill of the project (`backfill_project_telemetry`), which writes its
   spans again and so marks them.

### Why not a sum or a sketch per hour

A materialized view into a `SummingMergeTree` or an `AggregatingMergeTree` (runs and cost per
agent and hour, a quantile sketch) is the usual rollup. Here it would count a span written twice
twice (the dual write, the backfill and the reconcile write spans again; on staging 36% of the
stored rows were versions), keep a deleted or moved span, and give an approximate p95. A rollup by
run needs the run's spans deduplicated first, so it is built from `spans FINAL`, and the views only
mark what changed.

### Measured

`web/scripts/bench-agent-activity.mts`, ClickHouse 25.8 in Docker (4 CPUs, 16 GB), synthetic data:
one project with 2.5 million agent spans in 7 days (104,200 traces of 28 spans, 28 attribute keys
a span, 10% written again) and 3 million spans of other projects; 30 traces marked since the build;
a 7-day window whose edges fall inside runs. The rows of the three reads are the same.

Cold: the server caches and the OS page cache dropped. Warm: the median of 5 runs. Times in ms;
"disk 125 MB/s" limits the container's reads to the baseline of a gp3 volume.

| Read | Cold | Warm | Cold, disk 125 MB/s | Warm, disk 125 MB/s |
| --- | --- | --- | --- | --- |
| Before (spans, `error.type` from the attribute keys) | 370 | 388 | 1,565 | 439 |
| Spans, `is_error` materialized | 200 | 185 | 1,358 | 188 |
| Rollup, `is_error` materialized | 134 | 119 | 1,481 | 122 |

Warm, the rollup read is about 3 times faster than the read before, and it reads about a tenth
of the bytes (0.13 GiB uncompressed in place of 1.9 GiB). Cold on a slow disk, with every cache
dropped, the three reads cost about the same: the spans of the traces read from the spans (30
marked, a few across an edge) cost one granule per part and column each, and the rollup's own
parts are read from disk too. The rollup is 137 MiB for 5.9 million spans, so on a server it stays
in the page cache. The figures of a large production project come from
`scripts/build-agent-run-rollup.mts --check` after the build of old days.

## Consequences

- Each write to `spans` writes two more small rows: a mark and its queued copy.
- The build step reads the spans of the marked trace-days again: about one more read of each new
  span, of its narrow columns only.
- Before the operator builds the old days, reads are the span read, as before. The production
  steps are in the PR that adds this (runbook) and in `scripts/build-agent-run-rollup.mts`.
- A read sees a write once the write's mark is visible: as fresh as the span read.
- The build trusts that a write is visible to another statement within the build lag (2 minutes)
  after its mark: the part of the insert block is committed, and a replica has fetched it. A write
  that becomes visible later than that, with its trace-day built in between, would be missing from
  the rollup until the trace-day is written again.

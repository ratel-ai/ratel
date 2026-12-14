-- The agent run rollup (ADR-0029): the runs of each trace and day, built from `spans`, so the
-- agents activity reads one row per trace and day in place of each span. Additive and safe to run
-- again (IF NOT EXISTS). Each statement changes only metadata: the column is computed for the parts
-- already stored when they are read, and the rollup fills only from new writes. The heavy steps
-- (MATERIALIZE COLUMN, the build of old days) are operator steps, not migrations
-- (`scripts/build-agent-run-rollup.mts`).
--
-- The failure rule of the agents activity, stored once per span: status 2 or an `error.type`
-- attribute. A read of it no longer reads the attributes of each span. Until a part has the column
-- (MATERIALIZE COLUMN), a read computes it from the map. (`has(attributes.keys, ...)` would read
-- only the keys, but then an insert that leaves out `attributes` fails.)
ALTER TABLE spans {on_cluster} ADD COLUMN IF NOT EXISTS is_error UInt8 MATERIALIZED status_code = 2 OR mapContains(attributes, 'error.type');
-- The builds: one row per project, UTC day and trace, with the trace's agent spans of that day,
-- one tuple per agent, read from `spans FINAL`. `root_workflow` is 1 when one of the agent's spans
-- is a root `invoke_workflow` span (no parent). Its version is the time of that read minus the
-- build lag, in microseconds. A trace-day with no agent span is built with no runs.
CREATE TABLE IF NOT EXISTS agent_run_rollup {on_cluster} (
  project_id String,
  day Date,
  trace_id String,
  runs Array(Tuple(
    agent String,
    first_at DateTime64(6, 'UTC'),
    last_at DateTime64(6, 'UTC'),
    ended_at DateTime64(6, 'UTC'),
    failed UInt8,
    root_workflow UInt8,
    cost Nullable(Decimal(38, 6)),
    callers Array(String),
    invoke_callers Array(String),
    invoke_counts Array(UInt64))),
  min_received_at Nullable(DateTime64(6, 'UTC')),
  version UInt64
) ENGINE = ReplacingMergeTree(version)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, trace_id);
-- The marks: the time of the last write to each trace-day's spans, in microseconds. A trace-day
-- whose mark is newer than its build is read from the spans. A table of its own, so a merge never
-- drops a build for a mark.
CREATE TABLE IF NOT EXISTS agent_run_marks {on_cluster} (
  project_id String,
  day Date,
  trace_id String,
  version UInt64
) ENGINE = ReplacingMergeTree(version)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, trace_id);
-- The marks still to build, by the time they were written: what the build step reads.
CREATE TABLE IF NOT EXISTS agent_run_rollup_queue {on_cluster} (
  project_id String,
  day Date,
  trace_id String,
  marked_at DateTime64(6, 'UTC')
) ENGINE = MergeTree()
ORDER BY marked_at
TTL toDateTime(marked_at) + INTERVAL 30 DAY;
-- The first instant from which each trace-day has a build or a mark: the build of old days writes
-- it. A read whose window starts earlier reads the spans.
CREATE TABLE IF NOT EXISTS agent_run_rollup_coverage {on_cluster} (
  covered_since DateTime64(6, 'UTC'),
  recorded_at DateTime64(6, 'UTC') DEFAULT now64(6)
) ENGINE = MergeTree()
ORDER BY recorded_at;
CREATE MATERIALIZED VIEW IF NOT EXISTS agent_run_rollup_queue_feed {on_cluster} TO agent_run_rollup_queue AS
SELECT project_id, day, trace_id, fromUnixTimestamp64Micro(toInt64(version), 'UTC') AS marked_at
FROM agent_run_marks;
-- Each write to `spans` (a new span, a new version, a delete row) marks its trace-days. The time is
-- the block's (`nowInBlock64`), not the insert's start: a long insert marks each block when it is
-- written.
CREATE MATERIALIZED VIEW IF NOT EXISTS agent_run_rollup_marks {on_cluster} TO agent_run_marks AS
SELECT project_id, day, trace_id, version
FROM (
  SELECT project_id, toDate(started_at) AS day, trace_id,
    toUInt64(toUnixTimestamp64Micro(nowInBlock64(6))) AS version
  FROM spans
)
GROUP BY project_id, day, trace_id, version;
-- A deployment with no span yet (a new install) needs no build of old days: every trace-day it will
-- have is marked by the view above. The writes wait until the migrations are complete, and a span
-- written meanwhile (by an older process) makes the count non-zero: then the operator builds the
-- old days. The count reads the parts' row counts only.
INSERT INTO agent_run_rollup_coverage (covered_since)
SELECT toDateTime64(0, 6, 'UTC') WHERE (SELECT count() FROM spans) = 0;

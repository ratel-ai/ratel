-- The tasks of each trace, from the turn ledger (trace_turns and trace_turn_steps): what the
-- RQL column tasks reads, stored once per trace in place of a subquery per row.
CREATE TABLE IF NOT EXISTS trace_tasks {on_cluster} (
  project_id String,
  trace_id String,
  tasks Array(String),
  trace_started_at DateTime64(6, 'UTC'),
  updated_at DateTime64(6, 'UTC'),
  version UInt64,
  is_deleted UInt8 DEFAULT 0,
  INDEX trace_started_at_minmax trace_started_at TYPE minmax GRANULARITY 1
) ENGINE = ReplacingMergeTree(version, is_deleted)
ORDER BY (project_id, trace_id);

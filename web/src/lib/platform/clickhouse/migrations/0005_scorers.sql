-- Scorers, from trace_scorers: what the scores table joins for a scorer's name and kind.
CREATE TABLE IF NOT EXISTS scorers {on_cluster} (
  project_id String,
  scorer_id String,
  name String,
  kind Nullable(String),
  scope Nullable(String),
  enabled Bool,
  created_at DateTime64(6, 'UTC'),
  updated_at DateTime64(6, 'UTC'),
  version UInt64,
  is_deleted UInt8 DEFAULT 0,
  INDEX updated_at_minmax updated_at TYPE minmax GRANULARITY 1
) ENGINE = ReplacingMergeTree(version, is_deleted)
ORDER BY (project_id, scorer_id);

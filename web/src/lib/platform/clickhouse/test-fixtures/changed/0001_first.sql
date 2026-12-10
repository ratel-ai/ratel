-- A table for the runner's tests.
CREATE TABLE IF NOT EXISTS first {on_cluster} (
  project_id String,
  id String,
  version UInt64,
  is_deleted UInt8
) ENGINE = ReplacingMergeTree(version, is_deleted) ORDER BY (project_id, id);
-- edited after it was applied

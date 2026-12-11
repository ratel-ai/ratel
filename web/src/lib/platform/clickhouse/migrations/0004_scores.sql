-- Scores, from trace_scores: one score per scorer and trace.
CREATE TABLE IF NOT EXISTS scores {on_cluster} (
  project_id String,
  trace_started_at DateTime64(6, 'UTC'),
  scorer_id String,
  trace_id String,
  value Float64,
  passed Nullable(Bool),
  confidence Nullable(Float64),
  scored_at DateTime64(6, 'UTC'),
  version UInt64,
  is_deleted UInt8 DEFAULT 0
) ENGINE = ReplacingMergeTree(version, is_deleted)
PARTITION BY toYYYYMM(trace_started_at)
ORDER BY (project_id, toDate(trace_started_at), scorer_id, trace_id);

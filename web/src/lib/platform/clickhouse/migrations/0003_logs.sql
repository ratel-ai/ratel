-- Logs, from otel_logs. trace_id is '' for a log outside a trace.
CREATE TABLE IF NOT EXISTS logs {on_cluster} (
  project_id String,
  occurred_at DateTime64(6, 'UTC'),
  trace_id String,
  id String,
  span_id Nullable(String),
  event_name String,
  event_id Nullable(String),
  source_id Nullable(String),
  ingest_source Nullable(String),
  severity_number Int64,
  service_name Nullable(String),
  scope_name Nullable(String),
  body Nullable(String),
  experiment_name Nullable(String),
  experiment_arm Nullable(String),
  experiment_role Nullable(String),
  experiment_selection_id Nullable(String),
  experiment_attrs Nullable(String),
  attributes Map(String, String),
  attrs_truncated Bool,
  received_at DateTime64(6, 'UTC'),
  version UInt64,
  is_deleted UInt8 DEFAULT 0
) ENGINE = ReplacingMergeTree(version, is_deleted)
PARTITION BY toYYYYMM(occurred_at)
ORDER BY (project_id, toDate(occurred_at), trace_id, id);

-- Tool calls, from the trace_events rows of type invoke_end and invoke_error that name a tool.
CREATE TABLE IF NOT EXISTS tool_calls {on_cluster} (
  project_id String,
  id String,
  tool String,
  status String,
  duration_ms Nullable(Int64),
  occurred_at DateTime64(6, 'UTC'),
  received_at DateTime64(6, 'UTC'),
  source String,
  trace_id Nullable(String),
  span_id Nullable(String),
  mcp_server Nullable(String),
  session_id Nullable(String),
  end_user_id Nullable(String),
  environment Nullable(String),
  error_message Nullable(String),
  version UInt64,
  is_deleted UInt8 DEFAULT 0,
  INDEX occurred_at_minmax occurred_at TYPE minmax GRANULARITY 1
) ENGINE = ReplacingMergeTree(version, is_deleted)
ORDER BY (project_id, id);

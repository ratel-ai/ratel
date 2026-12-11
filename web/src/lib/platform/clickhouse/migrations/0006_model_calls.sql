-- Model calls, from events joined to event_metrics (what the RQL table prompts reads, and the
-- cache write tokens and finish reason of the RQL table events). dedupe_hash is the call's
-- identity; the writer uses the event id when the call has no hash.
CREATE TABLE IF NOT EXISTS model_calls {on_cluster} (
  project_id String,
  dedupe_hash String,
  id String,
  trace_id Nullable(String),
  span_id Nullable(String),
  occurred_at DateTime64(6, 'UTC'),
  received_at DateTime64(6, 'UTC'),
  provider Nullable(String),
  model Nullable(String),
  stream Nullable(Bool),
  finish_reason Nullable(String),
  latency_ms Nullable(Int64),
  input_tokens Nullable(Int64),
  output_tokens Nullable(Int64),
  cached_tokens Nullable(Int64),
  cache_write_tokens Nullable(Int64),
  reasoning_tokens Nullable(Int64),
  cost_usd Nullable(Decimal(18, 6)),
  skills_tokens Float64,
  tools_tokens Float64,
  history_tokens Float64,
  memory_tokens Float64,
  user_input_tokens Float64,
  tools_total_count Int64,
  tools_used_count Int64,
  version UInt64,
  is_deleted UInt8 DEFAULT 0,
  INDEX occurred_at_minmax occurred_at TYPE minmax GRANULARITY 1
) ENGINE = ReplacingMergeTree(version, is_deleted)
ORDER BY (project_id, dedupe_hash);

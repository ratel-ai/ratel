-- Trace events and their search hits, from trace_events and trace_event_hits (RTL-2264): every
-- column of Postgres, the payload as JSON text. Nothing reads them yet; Postgres stays the record.
--
-- The key (decision identity-keys: a sorting key holds only values that never change). A stored
-- event's time can change: an SDK event that supersedes the OTLP row of the same id rewrites it
-- in place (`runtimeParentUpdate` in consolidate.ts sets occurred_at and received_at again), and
-- the agent-run backfill sets received_at again. So the time is not in the key, and there is no
-- partition by month: a key of project, day and id would leave the old row under its old day.
-- The key is the project and the event id, as tool_calls (0007). A minmax index on the event time
-- keeps the reads of a time range cheap.
--
-- A hit is keyed by its event and rank, Postgres's unique key. It carries its event's time, source
-- and received time, so the backfill and the reconcile can go by day and the retention can delete
-- the hits of the SDK's own events with their events.
CREATE TABLE IF NOT EXISTS trace_events {on_cluster} (
  project_id String,
  id String,
  type String,
  schema_version Nullable(Int64),
  session_id Nullable(String),
  occurred_at Nullable(DateTime64(6, 'UTC')),
  received_at DateTime64(6, 'UTC'),
  event_time DateTime64(6, 'UTC'),
  ingest_source Nullable(String),
  client_event_id String,
  event_id Nullable(String),
  source_id Nullable(String),
  invocation_id Nullable(String),
  trace_id Nullable(String),
  span_id Nullable(String),
  turn_id Nullable(String),
  tool_id Nullable(String),
  skill_id Nullable(String),
  query Nullable(String),
  origin Nullable(String),
  took_ms Nullable(Int64),
  error_message Nullable(String),
  top_k Nullable(Int64),
  hit_count Nullable(Int64),
  server Nullable(String),
  search_id Nullable(String),
  correlation_id Nullable(String),
  catalog_version Nullable(String),
  harness Nullable(String),
  environment Nullable(String),
  end_user_id Nullable(String),
  input_tokens Nullable(Int64),
  output_tokens Nullable(Int64),
  cost_usd Nullable(Decimal(12, 6)),
  payload String,
  version UInt64,
  is_deleted UInt8 DEFAULT 0,
  INDEX event_time_minmax event_time TYPE minmax GRANULARITY 1
) ENGINE = ReplacingMergeTree(version, is_deleted)
ORDER BY (project_id, id);

CREATE TABLE IF NOT EXISTS trace_event_hits {on_cluster} (
  project_id String,
  trace_event_id String,
  rank Int64,
  id String,
  end_user_id Nullable(String),
  target_type String,
  target_id String,
  score Nullable(Float64),
  event_time DateTime64(6, 'UTC'),
  received_at DateTime64(6, 'UTC'),
  ingest_source Nullable(String),
  version UInt64,
  is_deleted UInt8 DEFAULT 0,
  INDEX event_time_minmax event_time TYPE minmax GRANULARITY 1
) ENGINE = ReplacingMergeTree(version, is_deleted)
ORDER BY (project_id, trace_event_id, rank);

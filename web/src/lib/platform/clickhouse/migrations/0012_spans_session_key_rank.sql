-- The rank of the key that gave a span its session id (otel_spans.session_key_rank, ADR-0026):
-- null when no key of the project's own mapping gave it. The trace page and the conversation
-- filter of the trace list read it. Rows written before this column keep null until a resync.
ALTER TABLE spans {on_cluster} ADD COLUMN IF NOT EXISTS session_key_rank Nullable(Int16) AFTER session_id;

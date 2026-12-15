-- RTL-2250: a log's attributes as `otel_logs.attributes::text`, as `spans.attributes_json` keeps a
-- span's. The Map keeps each value as text, so a number and the same digits as text read alike; with
-- ClickHouse as the only store (CLICKHOUSE_ONLY), the ingest's join of a log to its span reads the
-- attributes from here as Postgres gave them. Additive and safe to run again. Rows written before
-- read '' and fall back to the Map.
ALTER TABLE logs {on_cluster} ADD COLUMN IF NOT EXISTS attributes_json String DEFAULT '' AFTER attributes;

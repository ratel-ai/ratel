-- RTL-4: the failed spans alone, so the agents' figures do not open `attributes` of every span.
-- `otel_spans` is the largest table and the build reads `attributes` of every row, under the lock
-- the migration transaction holds: ingest waits for it. On a large database, run this on production
-- before the deploy, outside a transaction (psql autocommit):
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "otel_spans_project_errors_started_idx" ON "otel_spans" USING btree ("project_id","started_at","agent_key","trace_id") WHERE ("otel_spans"."status_code" = 2 or "otel_spans"."attributes" ? 'error.type');
-- If that build fails, it leaves an invalid index: drop it (DROP INDEX CONCURRENTLY), then run it again.
CREATE INDEX IF NOT EXISTS "otel_spans_project_errors_started_idx" ON "otel_spans" USING btree ("project_id","started_at","agent_key","trace_id") WHERE ("otel_spans"."status_code" = 2 or "otel_spans"."attributes" ? 'error.type');

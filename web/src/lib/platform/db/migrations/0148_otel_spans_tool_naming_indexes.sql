-- Production, 2026-12-14: trace signals' tool naming (`readToolNaming` in
-- `readings/trace-signals/signals/otel-facts-query.ts`) counted each trace's `execute_tool` spans
-- and those without `gen_ai.agent.name`. No index had `operation_name`, so the read took every span
-- of the project's window from `otel_spans_project_started_trace_idx`, opened its row and its
-- out-of-line `attributes`, and passed the statement timeout. With these two partial indexes, each
-- of the two counts is an index-only scan of the tool spans alone.
-- Each build scans otel_spans one time, and the migrator runs every pending migration in one
-- transaction, where a plain CREATE INDEX blocks writes to the table for that scan. To avoid the
-- block on a large database, run these on production before the deploy, outside a transaction (psql
-- autocommit):
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "otel_spans_project_tools_started_idx" ON "otel_spans" USING btree ("project_id","started_at","trace_id") WHERE "otel_spans"."operation_name" = 'execute_tool';
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "otel_spans_project_unnamed_tools_started_idx" ON "otel_spans" USING btree ("project_id","started_at","trace_id") WHERE "otel_spans"."operation_name" = 'execute_tool' and not ("otel_spans"."attributes" ? 'gen_ai.agent.name');
-- The statements below are then no-ops. If a CONCURRENTLY build fails it leaves an INVALID index,
-- and the statements below do not repair it: DROP INDEX CONCURRENTLY it and run it again.
CREATE INDEX IF NOT EXISTS "otel_spans_project_tools_started_idx" ON "otel_spans" USING btree ("project_id","started_at","trace_id") WHERE "otel_spans"."operation_name" = 'execute_tool';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "otel_spans_project_unnamed_tools_started_idx" ON "otel_spans" USING btree ("project_id","started_at","trace_id") WHERE "otel_spans"."operation_name" = 'execute_tool' and not ("otel_spans"."attributes" ? 'gen_ai.agent.name');

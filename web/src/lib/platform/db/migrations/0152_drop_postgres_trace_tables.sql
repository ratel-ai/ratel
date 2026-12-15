-- RTL-2282 (ADR-0025, amendment 2026-12-15): ClickHouse is the only store of the trace data, so
-- the six Postgres tables of it go, with the bookkeeping of the removed backfill
-- (`telemetry_backfills`) and the Postgres side of RQL (the schema "rql" of 0057 and the role
-- ratel_rql). It cannot be undone: a deployment runs the backfill on the last version that has it
-- before it upgrades (docs/self-hosting/install.md). No CASCADE: an object that still depends on a
-- table stops the migration instead of going with it.

-- The two foreign keys to trace_events: the events are in ClickHouse now.
ALTER TABLE "intent_cluster_assignments" DROP CONSTRAINT IF EXISTS "intent_cluster_assignments_trace_event_id_trace_events_id_fk";--> statement-breakpoint
ALTER TABLE "query_intent_occurrences" DROP CONSTRAINT IF EXISTS "query_intent_occurrences_trace_event_id_trace_events_id_fk";--> statement-breakpoint

-- The Postgres views of RQL read these tables. RQL runs on ClickHouse only.
DROP SCHEMA IF EXISTS "rql" CASCADE;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ratel_rql') THEN
    DROP ROLE ratel_rql;
  END IF;
EXCEPTION
  WHEN insufficient_privilege OR dependent_objects_still_exist THEN
    RAISE NOTICE 'The role ratel_rql stays: % cannot drop it. It has no grant left; a superuser can run DROP ROLE ratel_rql.', current_user;
END
$$;--> statement-breakpoint

DROP TABLE IF EXISTS "trace_event_hits";--> statement-breakpoint
DROP TABLE IF EXISTS "trace_events";--> statement-breakpoint
DROP TABLE IF EXISTS "otel_logs";--> statement-breakpoint
DROP TABLE IF EXISTS "otel_spans";--> statement-breakpoint
DROP TABLE IF EXISTS "trace_scores";--> statement-breakpoint
DROP TABLE IF EXISTS "otel_trace_summaries";--> statement-breakpoint
DROP TABLE IF EXISTS "telemetry_backfills";

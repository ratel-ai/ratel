-- The agents' GitHub event source reads the stored deliveries in the order they were received,
-- from the position it keeps in agent_event_cursors (one row per source), a page at a time.
-- The index on github_events scans the table one time, and the migrator runs every pending
-- migration in one transaction, where a plain CREATE INDEX blocks writes to the table for that
-- scan. To avoid the block on a large database, run this on production before the deploy, outside
-- a transaction (psql autocommit):
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "github_events_received_idx" ON "github_events" USING btree ("received_at","id");
-- The statement below is then a no-op. If a CONCURRENTLY build fails it leaves an INVALID index:
-- DROP INDEX CONCURRENTLY it and run it again.
CREATE TABLE "agent_event_cursors" (
	"source" text PRIMARY KEY NOT NULL,
	"position" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "github_events_received_idx" ON "github_events" USING btree ("received_at","id");
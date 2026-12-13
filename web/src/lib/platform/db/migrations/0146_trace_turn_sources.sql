-- FCI-82: the source of each turn (its agent and its MCP server, from its root spans), so Health,
-- Tasks and Intents can read one source. The build fills new turns (`lib/ledger/turns/sources.ts`);
-- the `backfill_turn_sources` job fills older turns in small batches (`turns/backfill-sources.ts`).
-- The new columns are nullable, so the ALTERs only change the catalog. On a large database, build
-- the indexes on production before the deploy, outside a transaction (psql autocommit):
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "trace_turns_project_agent_idx" ON "trace_turns" USING btree ("project_id","agent_key");
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "trace_turns_project_mcp_server_idx" ON "trace_turns" USING btree ("project_id","mcp_server") WHERE "trace_turns"."mcp_server" is not null;
-- If a build fails, it leaves an invalid index: drop it (DROP INDEX CONCURRENTLY), then run it again.
ALTER TABLE "trace_turns" ADD COLUMN IF NOT EXISTS "agent_key" text;--> statement-breakpoint
ALTER TABLE "trace_turns" ADD COLUMN IF NOT EXISTS "mcp_server" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trace_turns_project_agent_idx" ON "trace_turns" USING btree ("project_id","agent_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trace_turns_project_mcp_server_idx" ON "trace_turns" USING btree ("project_id","mcp_server") WHERE "trace_turns"."mcp_server" is not null;

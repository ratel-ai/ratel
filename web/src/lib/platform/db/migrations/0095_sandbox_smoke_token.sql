-- The smoke check of a version finds the version by the hash of its run token. The migration runs
-- in a transaction, so its CREATE INDEX cannot be CONCURRENTLY and would block the writes to
-- sandbox_versions while it builds. On a large table, run these on production before the deploy,
-- outside a transaction (psql autocommit); the new column is nullable with no default, so adding it
-- does not rewrite the table:
--   ALTER TABLE "sandbox_versions" ADD COLUMN IF NOT EXISTS "smoke_token_hash" text;
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sandbox_versions_smoke_token_hash_idx" ON "sandbox_versions" USING btree ("smoke_token_hash");
-- The two statements below are then no-ops.
ALTER TABLE "sandbox_versions" ADD COLUMN IF NOT EXISTS "smoke_token_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sandbox_versions_smoke_token_hash_idx" ON "sandbox_versions" USING btree ("smoke_token_hash");

-- RP-1158: one source build (`Build on Ratel`) of a code agent at a commit while it is not failed.
-- `sandbox_builds` is small, but the build still scans it under the lock the migration transaction
-- holds. To avoid the block on a large database, run this on production before the deploy,
-- outside a transaction (psql autocommit):
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sandbox_builds_source_commit_idx" ON "sandbox_builds" USING btree ("code_agent_id","commit_sha") WHERE "sandbox_builds"."kind" = 'source' and "sandbox_builds"."state" <> 'failed';
CREATE UNIQUE INDEX IF NOT EXISTS "sandbox_builds_source_commit_idx" ON "sandbox_builds" USING btree ("code_agent_id","commit_sha") WHERE "sandbox_builds"."kind" = 'source' and "sandbox_builds"."state" <> 'failed';

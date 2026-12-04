ALTER TABLE "pull_request_checks" ADD COLUMN "source_build_id" uuid;--> statement-breakpoint
ALTER TABLE "sandbox_builds" ADD COLUMN "kind" text DEFAULT 'simulated' NOT NULL;--> statement-breakpoint
ALTER TABLE "code_agents" ADD COLUMN "image_source" text;--> statement-breakpoint
ALTER TABLE "sandbox_versions" ADD COLUMN "source" text DEFAULT 'push' NOT NULL;--> statement-breakpoint
-- RP-1158: one source build (`Build on Ratel`) of a code agent at a commit while it is not failed.
-- `sandbox_builds` is small, but the build still scans it under the lock the migration transaction
-- holds. To avoid the block on a large database, run this on production before the deploy,
-- outside a transaction (psql autocommit):
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sandbox_builds_source_commit_idx" ON "sandbox_builds" USING btree ("code_agent_id","commit_sha") WHERE "sandbox_builds"."kind" = 'source' and "sandbox_builds"."state" <> 'failed';
CREATE UNIQUE INDEX IF NOT EXISTS "sandbox_builds_source_commit_idx" ON "sandbox_builds" USING btree ("code_agent_id","commit_sha") WHERE "sandbox_builds"."kind" = 'source' and "sandbox_builds"."state" <> 'failed';
-- The origin of a sandbox version: the branch and the pull request that its push or its build
-- recorded (`views/sandboxes/domain/origin.ts`). Nullable columns, no default and no backfill: old
-- rows stay valid. A version with no origin of its own reads the one of the build that made it,
-- by `sandbox_builds.sandbox_version_id`, so that column gets an index. sandbox_builds holds a few
-- rows per code agent, so the index builds at once. On a large database, run before the deploy,
-- outside a transaction (psql autocommit):
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sandbox_builds_version_idx" ON "sandbox_builds" USING btree ("sandbox_version_id") WHERE "sandbox_builds"."sandbox_version_id" is not null;
-- If a build fails, it leaves an invalid index: drop it (DROP INDEX CONCURRENTLY), then run it again.
ALTER TABLE "sandbox_builds" ADD COLUMN "branch" text;--> statement-breakpoint
ALTER TABLE "sandbox_builds" ADD COLUMN "pull_request_title" text;--> statement-breakpoint
ALTER TABLE "sandbox_versions" ADD COLUMN "git_branch" text;--> statement-breakpoint
ALTER TABLE "sandbox_versions" ADD COLUMN "git_pull_request" integer;--> statement-breakpoint
ALTER TABLE "sandbox_versions" ADD COLUMN "git_pull_request_title" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sandbox_builds_version_idx" ON "sandbox_builds" USING btree ("sandbox_version_id") WHERE "sandbox_builds"."sandbox_version_id" is not null;
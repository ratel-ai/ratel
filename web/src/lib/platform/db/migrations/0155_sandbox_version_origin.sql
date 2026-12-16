ALTER TABLE "sandbox_builds" ADD COLUMN "branch" text;--> statement-breakpoint
ALTER TABLE "sandbox_builds" ADD COLUMN "pull_request_title" text;--> statement-breakpoint
ALTER TABLE "sandbox_versions" ADD COLUMN "git_branch" text;--> statement-breakpoint
ALTER TABLE "sandbox_versions" ADD COLUMN "git_pull_request" integer;--> statement-breakpoint
ALTER TABLE "sandbox_versions" ADD COLUMN "git_pull_request_title" text;
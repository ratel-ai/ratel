ALTER TABLE "pull_request_checks" ADD COLUMN "source_build_id" uuid;--> statement-breakpoint
ALTER TABLE "code_agents" ADD COLUMN "image_source" text;
ALTER TABLE "sandbox_builds" ADD COLUMN "notify" jsonb;--> statement-breakpoint
ALTER TABLE "sandbox_builds" ADD COLUMN "notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sandbox_builds" ADD COLUMN "notify_error" text;--> statement-breakpoint
ALTER TABLE "slack_connections" ADD COLUMN "scopes" text[];
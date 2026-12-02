ALTER TABLE "sandbox_builds" ADD COLUMN "kind" text DEFAULT 'simulated' NOT NULL;--> statement-breakpoint
ALTER TABLE "sandbox_versions" ADD COLUMN "source" text DEFAULT 'push' NOT NULL;
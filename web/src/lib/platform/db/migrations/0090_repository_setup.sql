ALTER TABLE "project_repositories" ADD COLUMN "ci_api_key_id" uuid;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "setup_pull_request_url" text;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "setup_workflows" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_ci_api_key_id_api_keys_id_fk" FOREIGN KEY ("ci_api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE set null ON UPDATE no action;
CREATE TABLE "pull_request_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" bigint NOT NULL,
	"pull_request" integer NOT NULL,
	"head_sha" text NOT NULL,
	"base_sha" text NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"selection" jsonb,
	"before_version_id" uuid,
	"after_version_id" uuid,
	"runs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"comment_id" bigint,
	"wait_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pull_request_checks" ADD CONSTRAINT "pull_request_checks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pull_request_checks_head_idx" ON "pull_request_checks" USING btree ("project_id","repository_id","pull_request","head_sha");--> statement-breakpoint
CREATE INDEX "pull_request_checks_state_idx" ON "pull_request_checks" USING btree ("state");
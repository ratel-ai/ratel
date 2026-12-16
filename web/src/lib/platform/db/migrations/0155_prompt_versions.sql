CREATE TABLE "prompt_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"prompt_id" uuid NOT NULL,
	"version" integer,
	"base_version" integer,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"text" text NOT NULL,
	"status" text,
	"source" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "prompt_versions_source_check" CHECK ("prompt_versions"."source" in ('create', 'edit', 'publish', 'archive', 'restore', 'proposal', 'backfill')),
	CONSTRAINT "prompt_versions_candidate_check" CHECK (("prompt_versions"."version" is null) = ("prompt_versions"."status" is null))
);
--> statement-breakpoint
ALTER TABLE "prompt_versions" ADD CONSTRAINT "prompt_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_versions" ADD CONSTRAINT "prompt_versions_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_versions_prompt_version_idx" ON "prompt_versions" USING btree ("prompt_id","version") WHERE "prompt_versions"."version" is not null;--> statement-breakpoint
CREATE INDEX "prompt_versions_project_prompt_idx" ON "prompt_versions" USING btree ("project_id","prompt_id","created_at");--> statement-breakpoint
-- The current row of each prompt that exists now is its first known version (RTL-2303).
INSERT INTO "prompt_versions" ("project_id", "prompt_id", "version", "name", "description", "text", "status", "source", "created_at", "published_at")
SELECT "project_id", "id", "version", "name", "description", "text", "status", 'backfill', "updated_at", CASE WHEN "status" = 'published' THEN "published_at" ELSE NULL END
FROM "prompts";

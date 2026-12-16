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
CREATE TABLE "prompt_edit_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"target" text NOT NULL,
	"target_key" text NOT NULL,
	"prompt_id" uuid,
	"code_agent_id" uuid,
	"prompt_name" text NOT NULL,
	"base_version" text NOT NULL,
	"base_text" text NOT NULL,
	"candidate_text" text,
	"candidate_id" uuid,
	"pattern" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version_source" text DEFAULT 'live_at_time' NOT NULL,
	"status" text DEFAULT 'drafting' NOT NULL,
	"blocked_reason" text,
	"pr_url" text,
	"published_version" text,
	"model" text,
	"spend_usd" double precision,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_edit_proposals_target_check" CHECK ("prompt_edit_proposals"."target" in ('catalog', 'code')),
	CONSTRAINT "prompt_edit_proposals_version_source_check" CHECK ("prompt_edit_proposals"."version_source" in ('sdk', 'text_match', 'live_at_time')),
	CONSTRAINT "prompt_edit_proposals_status_check" CHECK ("prompt_edit_proposals"."status" in ('drafting', 'ready', 'failed', 'budget_refused', 'published', 'pr_open', 'blocked', 'superseded'))
);
--> statement-breakpoint
ALTER TABLE "prompt_versions" ADD CONSTRAINT "prompt_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_versions" ADD CONSTRAINT "prompt_versions_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_edit_proposals" ADD CONSTRAINT "prompt_edit_proposals_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_edit_proposals" ADD CONSTRAINT "prompt_edit_proposals_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_edit_proposals" ADD CONSTRAINT "prompt_edit_proposals_code_agent_id_code_agents_id_fk" FOREIGN KEY ("code_agent_id") REFERENCES "public"."code_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_edit_proposals" ADD CONSTRAINT "prompt_edit_proposals_candidate_id_prompt_versions_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."prompt_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_versions_prompt_version_idx" ON "prompt_versions" USING btree ("prompt_id","version") WHERE "prompt_versions"."version" is not null;--> statement-breakpoint
CREATE INDEX "prompt_versions_project_prompt_idx" ON "prompt_versions" USING btree ("project_id","prompt_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_edit_proposals_open_idx" ON "prompt_edit_proposals" USING btree ("project_id","target_key","pattern") WHERE "prompt_edit_proposals"."status" not in ('superseded', 'published');--> statement-breakpoint
CREATE INDEX "prompt_edit_proposals_project_idx" ON "prompt_edit_proposals" USING btree ("project_id","created_at");--> statement-breakpoint
-- The current row of each prompt that exists now is its first known version (RTL-2303).
INSERT INTO "prompt_versions" ("project_id", "prompt_id", "version", "name", "description", "text", "status", "source", "created_at", "published_at")
SELECT "project_id", "id", "version", "name", "description", "text", "status", 'backfill', "updated_at", CASE WHEN "status" = 'published' THEN "published_at" ELSE NULL END
FROM "prompts";

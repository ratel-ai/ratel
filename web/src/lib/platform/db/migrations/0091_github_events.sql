CREATE TABLE "github_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" bigint NOT NULL,
	"delivery_id" text NOT NULL,
	"type" text NOT NULL,
	"action" text,
	"sha" text,
	"branch" text,
	"pull_request" integer,
	"actor_login" text,
	"environment" text,
	"conclusion" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"code_agent_ids" uuid[] DEFAULT '{}' NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "github_events" ADD CONSTRAINT "github_events_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "github_events_delivery_idx" ON "github_events" USING btree ("project_id","delivery_id");--> statement-breakpoint
CREATE INDEX "github_events_project_occurred_idx" ON "github_events" USING btree ("project_id","occurred_at");--> statement-breakpoint
CREATE INDEX "github_events_occurred_idx" ON "github_events" USING btree ("occurred_at");
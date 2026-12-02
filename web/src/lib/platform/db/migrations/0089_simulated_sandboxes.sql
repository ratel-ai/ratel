CREATE TABLE "repository_daily_spend" (
	"organization_id" uuid NOT NULL,
	"day" date NOT NULL,
	"budget" text NOT NULL,
	"usd" double precision NOT NULL,
	CONSTRAINT "repository_daily_spend_organization_id_day_budget_pk" PRIMARY KEY("organization_id","day","budget")
);
--> statement-breakpoint
CREATE TABLE "sandbox_builds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"code_agent_id" uuid NOT NULL,
	"commit_sha" text NOT NULL,
	"trigger" text NOT NULL,
	"pull_request" integer,
	"state" text NOT NULL,
	"phase" text,
	"reason" text,
	"spend_usd" double precision DEFAULT 0 NOT NULL,
	"log" text,
	"faithfulness" double precision,
	"tool_notes" jsonb,
	"replay" jsonb,
	"build_key_id" uuid,
	"sandbox_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"phase_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "tool_recordings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tool_simulator_id" uuid NOT NULL,
	"args_hash" text NOT NULL,
	"args" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"trace_id" text NOT NULL,
	"span_id" text NOT NULL,
	"seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tool_simulators" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"code_agent_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"schema" jsonb,
	"description" text,
	"notes" text,
	"source" text DEFAULT 'generated' NOT NULL,
	"example_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sandbox_builds" ADD CONSTRAINT "sandbox_builds_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_builds" ADD CONSTRAINT "sandbox_builds_code_agent_id_code_agents_id_fk" FOREIGN KEY ("code_agent_id") REFERENCES "public"."code_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_builds" ADD CONSTRAINT "sandbox_builds_sandbox_version_id_sandbox_versions_id_fk" FOREIGN KEY ("sandbox_version_id") REFERENCES "public"."sandbox_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_recordings" ADD CONSTRAINT "tool_recordings_tool_simulator_id_tool_simulators_id_fk" FOREIGN KEY ("tool_simulator_id") REFERENCES "public"."tool_simulators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_simulators" ADD CONSTRAINT "tool_simulators_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_simulators" ADD CONSTRAINT "tool_simulators_code_agent_id_code_agents_id_fk" FOREIGN KEY ("code_agent_id") REFERENCES "public"."code_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sandbox_builds_agent_created_idx" ON "sandbox_builds" USING btree ("code_agent_id","created_at");--> statement-breakpoint
CREATE INDEX "sandbox_builds_open_idx" ON "sandbox_builds" USING btree ("state") WHERE "sandbox_builds"."state" in ('waiting_for_traces', 'queued', 'building');--> statement-breakpoint
CREATE UNIQUE INDEX "tool_recordings_span_idx" ON "tool_recordings" USING btree ("tool_simulator_id","span_id");--> statement-breakpoint
CREATE INDEX "tool_recordings_hash_idx" ON "tool_recordings" USING btree ("tool_simulator_id","args_hash","seen_at");--> statement-breakpoint
CREATE INDEX "tool_recordings_seen_idx" ON "tool_recordings" USING btree ("tool_simulator_id","seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tool_simulators_agent_tool_idx" ON "tool_simulators" USING btree ("code_agent_id","tool_name");--> statement-breakpoint
CREATE INDEX "tool_simulators_project_tool_idx" ON "tool_simulators" USING btree ("project_id","tool_name");
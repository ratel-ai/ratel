CREATE TABLE "agent_routine_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"routine_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"trigger" text NOT NULL,
	"slot" timestamp with time zone,
	"requested_by" text,
	"job_id" uuid NOT NULL,
	"thread_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_routines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"scope" text DEFAULT 'project' NOT NULL,
	"user_id" text,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"instructions" text NOT NULL,
	"kind" text NOT NULL,
	"schedule" text,
	"time_zone" text DEFAULT 'UTC' NOT NULL,
	"tool_classes" jsonb DEFAULT '["read","propose"]'::jsonb NOT NULL,
	"output_channels" jsonb DEFAULT '["needs_you"]'::jsonb NOT NULL,
	"origin" text NOT NULL,
	"owner_id" text,
	"owner_name" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"budget_usd" double precision NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_routine_runs" ADD CONSTRAINT "agent_routine_runs_routine_id_agent_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."agent_routines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_routine_runs" ADD CONSTRAINT "agent_routine_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_routine_runs" ADD CONSTRAINT "agent_routine_runs_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_routines" ADD CONSTRAINT "agent_routines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_routine_runs_routine_created_idx" ON "agent_routine_runs" USING btree ("routine_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_routine_runs_routine_slot" ON "agent_routine_runs" USING btree ("routine_id","slot");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_routine_runs_job" ON "agent_routine_runs" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "agent_routines_project_idx" ON "agent_routines" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "agent_routines_due_idx" ON "agent_routines" USING btree ("next_run_at") WHERE "agent_routines"."enabled" and "agent_routines"."kind" = 'periodic';
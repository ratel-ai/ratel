CREATE TABLE "trace_session_issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_key" text NOT NULL,
	"tool_ids" text[] DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"severity" text NOT NULL,
	"occurrences" integer NOT NULL,
	"calls" integer NOT NULL,
	"sessions" integer NOT NULL,
	"tool_ms" bigint NOT NULL,
	"args_bytes" bigint NOT NULL,
	"cost_usd" numeric(12, 6),
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_key" text,
	"error_template" text,
	"error_class" text,
	"error_no_detail" boolean,
	"example_session_ids" text[] DEFAULT '{}' NOT NULL,
	"window_days" integer NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"last_run_id" uuid,
	"hint" jsonb,
	"waste" jsonb,
	"fixed_at" timestamp with time zone,
	"fix_baseline" jsonb,
	"fix_after" jsonb,
	"missed_runs" integer DEFAULT 0 NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trace_session_issues" ADD CONSTRAINT "trace_session_issues_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trace_session_issues" ADD CONSTRAINT "trace_session_issues_last_run_id_trace_signal_runs_id_fk" FOREIGN KEY ("last_run_id") REFERENCES "public"."trace_signal_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trace_session_issues_project_kind_subject_idx" ON "trace_session_issues" USING btree ("project_id","kind","subject_key");--> statement-breakpoint
CREATE INDEX "trace_session_issues_project_status_idx" ON "trace_session_issues" USING btree ("project_id","status");
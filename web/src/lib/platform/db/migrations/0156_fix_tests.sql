CREATE TABLE "fix_tests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"fix_id" text NOT NULL,
	"test_key" text NOT NULL,
	"version_key" text NOT NULL,
	"status" text NOT NULL,
	"refusal_code" text,
	"refusal_message" text,
	"prompt_name" text NOT NULL,
	"eval_id" uuid,
	"eval_name" text,
	"trials" integer DEFAULT 1 NOT NULL,
	"baseline_version_id" uuid NOT NULL,
	"baseline_label" text NOT NULL,
	"candidate_version_id" uuid NOT NULL,
	"candidate_label" text NOT NULL,
	"baseline_experiment_id" uuid,
	"candidate_experiment_id" uuid,
	"started_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "fix_tests_status_check" CHECK ("fix_tests"."status" in ('running', 'refused', 'completed'))
);
--> statement-breakpoint
CREATE TABLE "sandbox_run_config_reads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"ok" boolean NOT NULL,
	"reason" text,
	"prompts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sandbox_runs" ADD COLUMN "prompt_pins" jsonb;--> statement-breakpoint
ALTER TABLE "fix_tests" ADD CONSTRAINT "fix_tests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_run_config_reads" ADD CONSTRAINT "sandbox_run_config_reads_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_run_config_reads" ADD CONSTRAINT "sandbox_run_config_reads_run_id_sandbox_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."sandbox_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fix_tests_fix_key_idx" ON "fix_tests" USING btree ("project_id","fix_id","test_key");--> statement-breakpoint
CREATE INDEX "fix_tests_project_fix_idx" ON "fix_tests" USING btree ("project_id","fix_id","created_at");--> statement-breakpoint
CREATE INDEX "fix_tests_running_idx" ON "fix_tests" USING btree ("created_at") WHERE "fix_tests"."status" = 'running';--> statement-breakpoint
CREATE INDEX "sandbox_run_config_reads_run_idx" ON "sandbox_run_config_reads" USING btree ("run_id","created_at");
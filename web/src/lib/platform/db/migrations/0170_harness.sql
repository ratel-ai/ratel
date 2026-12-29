CREATE TABLE "harness_arm_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"arm" text NOT NULL,
	"prompt_candidate_id" uuid,
	"playbook_candidate_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"message" text,
	"evaluator" text NOT NULL,
	"ref" jsonb,
	"cases" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"passed" integer,
	"failed" integer,
	"invalid" integer,
	"pass_rate" double precision,
	"cost_usd" double precision,
	"latency_ms" double precision,
	CONSTRAINT "harness_arm_results_arm_check" CHECK (case "harness_arm_results"."arm" when 'baseline' then "harness_arm_results"."prompt_candidate_id" is null and "harness_arm_results"."playbook_candidate_id" is null when 'prompt' then "harness_arm_results"."prompt_candidate_id" is not null and "harness_arm_results"."playbook_candidate_id" is null when 'playbook' then "harness_arm_results"."prompt_candidate_id" is null and "harness_arm_results"."playbook_candidate_id" is not null when 'both' then "harness_arm_results"."prompt_candidate_id" is not null and "harness_arm_results"."playbook_candidate_id" is not null else false end),
	CONSTRAINT "harness_arm_results_status_check" CHECK ("harness_arm_results"."status" in ('pending', 'completed', 'refused', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "harness_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"method" text NOT NULL,
	"kind" text NOT NULL,
	"prompt_version_id" uuid,
	"playbook" jsonb,
	"summary" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "harness_candidates_kind_check" CHECK (case "harness_candidates"."kind" when 'prompt' then "harness_candidates"."prompt_version_id" is not null and "harness_candidates"."playbook" is null when 'playbook' then "harness_candidates"."playbook" is not null and "harness_candidates"."prompt_version_id" is null else false end)
);
--> statement-breakpoint
CREATE TABLE "harness_evaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"key" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"message" text,
	"evaluator" text NOT NULL,
	"ref" jsonb,
	"cases" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"score" jsonb,
	CONSTRAINT "harness_evaluations_status_check" CHECK ("harness_evaluations"."status" in ('pending', 'completed', 'refused', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "harness_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"prompt_id" uuid NOT NULL,
	"prompt_name" text NOT NULL,
	"base_version_id" uuid NOT NULL,
	"base_version" integer NOT NULL,
	"base_text" text NOT NULL,
	"methods" text[] NOT NULL,
	"seed" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"outcome_code" text,
	"outcome_message" text,
	"asked_eval" text,
	"evaluator" text,
	"eval_id" uuid,
	"dataset_id" uuid,
	"split_from" uuid,
	"split" jsonb,
	"progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"spend_usd" double precision DEFAULT 0 NOT NULL,
	"last_spend_at" timestamp with time zone,
	"started_by" text NOT NULL,
	"claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "harness_runs_status_check" CHECK ("harness_runs"."status" in ('queued', 'training', 'scoring', 'completed', 'refused', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "harness_arm_results" ADD CONSTRAINT "harness_arm_results_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_arm_results" ADD CONSTRAINT "harness_arm_results_run_id_harness_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."harness_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_arm_results" ADD CONSTRAINT "harness_arm_results_prompt_candidate_id_harness_candidates_id_fk" FOREIGN KEY ("prompt_candidate_id") REFERENCES "public"."harness_candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_arm_results" ADD CONSTRAINT "harness_arm_results_playbook_candidate_id_harness_candidates_id_fk" FOREIGN KEY ("playbook_candidate_id") REFERENCES "public"."harness_candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_candidates" ADD CONSTRAINT "harness_candidates_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_candidates" ADD CONSTRAINT "harness_candidates_run_id_harness_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."harness_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_candidates" ADD CONSTRAINT "harness_candidates_prompt_version_id_prompt_versions_id_fk" FOREIGN KEY ("prompt_version_id") REFERENCES "public"."prompt_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_evaluations" ADD CONSTRAINT "harness_evaluations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_evaluations" ADD CONSTRAINT "harness_evaluations_run_id_harness_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."harness_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_runs" ADD CONSTRAINT "harness_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_runs" ADD CONSTRAINT "harness_runs_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_runs" ADD CONSTRAINT "harness_runs_base_version_id_prompt_versions_id_fk" FOREIGN KEY ("base_version_id") REFERENCES "public"."prompt_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "harness_arm_results_run_arm_idx" ON "harness_arm_results" USING btree ("run_id","arm");--> statement-breakpoint
CREATE UNIQUE INDEX "harness_candidates_run_method_idx" ON "harness_candidates" USING btree ("run_id","method");--> statement-breakpoint
CREATE INDEX "harness_candidates_project_idx" ON "harness_candidates" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "harness_evaluations_run_key_idx" ON "harness_evaluations" USING btree ("run_id","key");--> statement-breakpoint
CREATE INDEX "harness_runs_project_created_idx" ON "harness_runs" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "harness_runs_open_idx" ON "harness_runs" USING btree ("created_at") WHERE "harness_runs"."status" in ('queued', 'training', 'scoring');
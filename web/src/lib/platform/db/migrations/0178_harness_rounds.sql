CREATE TABLE "harness_hard_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"part" text NOT NULL,
	"prompt_id" uuid,
	"version" integer NOT NULL,
	"case_id" uuid NOT NULL,
	"session_id" text NOT NULL,
	"failed" boolean NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"dataset_id" uuid NOT NULL,
	"eval_case_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "harness_hard_cases_part_case_key" UNIQUE NULLS NOT DISTINCT("project_id","part","prompt_id","case_id"),
	CONSTRAINT "harness_hard_cases_part_check" CHECK ("harness_hard_cases"."part" in ('prompt', 'playbook'))
);
--> statement-breakpoint
CREATE TABLE "harness_read_points" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"part" text NOT NULL,
	"prompt_id" uuid,
	"read_until" timestamp with time zone NOT NULL,
	"run_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "harness_read_points_part_key" UNIQUE NULLS NOT DISTINCT("project_id","part","prompt_id"),
	CONSTRAINT "harness_read_points_part_check" CHECK ("harness_read_points"."part" in ('prompt', 'playbook'))
);
--> statement-breakpoint
ALTER TABLE "harness_hard_cases" ADD CONSTRAINT "harness_hard_cases_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_hard_cases" ADD CONSTRAINT "harness_hard_cases_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_hard_cases" ADD CONSTRAINT "harness_hard_cases_run_id_harness_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."harness_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_read_points" ADD CONSTRAINT "harness_read_points_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_read_points" ADD CONSTRAINT "harness_read_points_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_read_points" ADD CONSTRAINT "harness_read_points_run_id_harness_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."harness_runs"("id") ON DELETE cascade ON UPDATE no action;
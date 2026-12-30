CREATE TABLE "harness_measurements" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"prompt_candidate_id" uuid NOT NULL,
	"playbook_candidate_id" uuid NOT NULL,
	"original_text" text NOT NULL,
	"versions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "harness_arm_results" ADD COLUMN "score_key" text;--> statement-breakpoint
ALTER TABLE "harness_runs" ADD COLUMN "kind" text DEFAULT 'training' NOT NULL;--> statement-breakpoint
ALTER TABLE "harness_measurements" ADD CONSTRAINT "harness_measurements_run_id_harness_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."harness_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_measurements" ADD CONSTRAINT "harness_measurements_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_measurements" ADD CONSTRAINT "harness_measurements_prompt_candidate_id_harness_candidates_id_fk" FOREIGN KEY ("prompt_candidate_id") REFERENCES "public"."harness_candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_measurements" ADD CONSTRAINT "harness_measurements_playbook_candidate_id_harness_candidates_id_fk" FOREIGN KEY ("playbook_candidate_id") REFERENCES "public"."harness_candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "harness_measurements_project_idx" ON "harness_measurements" USING btree ("project_id","created_at");--> statement-breakpoint
ALTER TABLE "harness_runs" ADD CONSTRAINT "harness_runs_kind_check" CHECK ("harness_runs"."kind" in ('training', 'measurement'));
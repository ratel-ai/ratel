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
ALTER TABLE "sandbox_run_config_reads" ADD CONSTRAINT "sandbox_run_config_reads_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_run_config_reads" ADD CONSTRAINT "sandbox_run_config_reads_run_id_sandbox_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."sandbox_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sandbox_run_config_reads_run_idx" ON "sandbox_run_config_reads" USING btree ("run_id","created_at");
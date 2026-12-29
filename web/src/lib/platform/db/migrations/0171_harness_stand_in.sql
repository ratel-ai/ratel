ALTER TABLE "harness_arm_results" ADD COLUMN "stand_in" jsonb;--> statement-breakpoint
ALTER TABLE "harness_runs" ADD COLUMN "prompt_recorded" boolean;--> statement-breakpoint
ALTER TABLE "harness_runs" ADD COLUMN "notes" text[] DEFAULT '{}' NOT NULL;
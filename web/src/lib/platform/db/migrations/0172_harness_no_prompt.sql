ALTER TABLE "harness_runs" ALTER COLUMN "prompt_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "harness_runs" ALTER COLUMN "prompt_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "harness_runs" ALTER COLUMN "base_version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "harness_runs" ALTER COLUMN "base_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "harness_runs" ADD CONSTRAINT "harness_runs_prompt_check" CHECK (num_nulls("harness_runs"."prompt_id", "harness_runs"."prompt_name", "harness_runs"."base_version_id", "harness_runs"."base_version") in (0, 4));
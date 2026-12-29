ALTER TABLE "eval_experiments" ADD COLUMN "provider_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_experiments" ADD COLUMN "provider_failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "eval_trials" ADD COLUMN "scoring_tries" integer DEFAULT 0 NOT NULL;
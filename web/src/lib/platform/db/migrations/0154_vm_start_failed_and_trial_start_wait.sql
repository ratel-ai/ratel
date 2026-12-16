ALTER TABLE "eval_trials" ADD COLUMN "start_waiting_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sandbox_vms" ADD COLUMN "start_failed" boolean DEFAULT false NOT NULL;
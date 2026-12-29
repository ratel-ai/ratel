ALTER TABLE "trace_task_outcomes" ADD COLUMN "cost_usd" numeric(12, 6);--> statement-breakpoint
ALTER TABLE "trace_task_outcomes" ADD COLUMN "tokens" integer;--> statement-breakpoint
ALTER TABLE "trace_task_outcomes" ADD COLUMN "priced" boolean;--> statement-breakpoint
ALTER TABLE "trace_turn_outcomes" ADD COLUMN "doubt" text;
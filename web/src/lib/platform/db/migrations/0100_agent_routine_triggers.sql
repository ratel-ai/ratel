DROP INDEX "agent_routine_runs_routine_slot";--> statement-breakpoint
ALTER TABLE "agent_routine_runs" ADD COLUMN "run_key" text;--> statement-breakpoint
ALTER TABLE "agent_routine_runs" ADD COLUMN "events" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_routines" ADD COLUMN "triggers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_routines" ADD COLUMN "event_cursor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "agent_routine_runs" SET "run_key" = 'schedule:' || to_char("slot" at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') WHERE "slot" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_routine_runs_routine_key" ON "agent_routine_runs" USING btree ("routine_id","run_key");
ALTER TABLE "agent_routines" ADD COLUMN "agent" text DEFAULT 'project' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_threads" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "agent_usage" ADD COLUMN "organization_guess" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "agent_threads_user_last_message_idx" ON "agent_threads" USING btree ("user_id","last_message_at") WHERE "agent_threads"."user_id" is not null;
CREATE TABLE "agent_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sender_agent" text NOT NULL,
	"sender_key" text NOT NULL,
	"target_agent" text NOT NULL,
	"target_project_id" uuid,
	"target_user_id" text,
	"organization_id" uuid NOT NULL,
	"acting_user_id" text,
	"intent" text NOT NULL,
	"payload" jsonb NOT NULL,
	"origin_thread_id" uuid NOT NULL,
	"target_thread_id" uuid,
	"hop" integer NOT NULL,
	"status" text NOT NULL,
	"answer" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_target_project_id_projects_id_fk" FOREIGN KEY ("target_project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_origin_thread_id_agent_threads_id_fk" FOREIGN KEY ("origin_thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_target_thread_id_agent_threads_id_fk" FOREIGN KEY ("target_thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_requests_sender_created_idx" ON "agent_requests" USING btree ("sender_key","created_at");--> statement-breakpoint
CREATE INDEX "agent_requests_origin_idx" ON "agent_requests" USING btree ("origin_thread_id");--> statement-breakpoint
CREATE INDEX "agent_requests_target_thread_idx" ON "agent_requests" USING btree ("target_thread_id");--> statement-breakpoint
CREATE INDEX "agent_requests_target_user_status_idx" ON "agent_requests" USING btree ("target_user_id","status") WHERE "agent_requests"."target_user_id" is not null;
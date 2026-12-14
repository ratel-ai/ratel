CREATE TABLE "session_issue_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"sweep_id" uuid,
	"thread_id" uuid,
	"title" text NOT NULL,
	"problem" text NOT NULL,
	"question" text NOT NULL,
	"question_hash" text NOT NULL,
	"group_name" text NOT NULL,
	"example_session_ids" text[] DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"asked" integer,
	"yes_session_ids" text[],
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "session_issue_proposals_status_check" CHECK ("session_issue_proposals"."status" in ('pending', 'stored', 'rejected', 'dropped'))
);
--> statement-breakpoint
CREATE TABLE "session_issue_sweeps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"thread_id" uuid,
	"reservation_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "session_issue_sweeps_status_check" CHECK ("session_issue_sweeps"."status" in ('open', 'done'))
);
--> statement-breakpoint
ALTER TABLE "session_issue_proposals" ADD CONSTRAINT "session_issue_proposals_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_issue_proposals" ADD CONSTRAINT "session_issue_proposals_sweep_id_session_issue_sweeps_id_fk" FOREIGN KEY ("sweep_id") REFERENCES "public"."session_issue_sweeps"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_issue_sweeps" ADD CONSTRAINT "session_issue_sweeps_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "session_issue_proposals_project_idx" ON "session_issue_proposals" USING btree ("project_id","status","created_at");--> statement-breakpoint
CREATE INDEX "session_issue_proposals_question_idx" ON "session_issue_proposals" USING btree ("project_id","question_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "session_issue_sweeps_thread_idx" ON "session_issue_sweeps" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "session_issue_sweeps_project_idx" ON "session_issue_sweeps" USING btree ("project_id","created_at");
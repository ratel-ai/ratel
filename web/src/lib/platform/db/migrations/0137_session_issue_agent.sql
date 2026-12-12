CREATE TABLE "session_issue_investigations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"issue_kind" text NOT NULL,
	"subject_key" text NOT NULL,
	"signal_id" uuid,
	"facts_hash" text NOT NULL,
	"rank" integer NOT NULL,
	"fixed_group" text,
	"thread_id" uuid,
	"reservation_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "session_issue_investigations_status_check" CHECK ("session_issue_investigations"."status" in ('open', 'recorded', 'unclear'))
);
--> statement-breakpoint
ALTER TABLE "session_issue_judge_calls" DROP CONSTRAINT "session_issue_judge_calls_purpose_check";--> statement-breakpoint
ALTER TABLE "session_issue_findings" ADD COLUMN "source" text DEFAULT 'judge' NOT NULL;--> statement-breakpoint
ALTER TABLE "session_issue_findings" ADD COLUMN "thread_id" uuid;--> statement-breakpoint
ALTER TABLE "session_issue_findings" ADD COLUMN "agent_group" text;--> statement-breakpoint
ALTER TABLE "session_issue_findings" ADD COLUMN "fixed_group" text;--> statement-breakpoint
ALTER TABLE "session_issue_findings" ADD COLUMN "signal_id" uuid;--> statement-breakpoint
ALTER TABLE "session_issue_investigations" ADD CONSTRAINT "session_issue_investigations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "session_issue_investigations_thread_idx" ON "session_issue_investigations" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "session_issue_investigations_project_idx" ON "session_issue_investigations" USING btree ("project_id","created_at");--> statement-breakpoint
ALTER TABLE "session_issue_findings" ADD CONSTRAINT "session_issue_findings_source_check" CHECK ("session_issue_findings"."source" in ('judge', 'agent'));--> statement-breakpoint
ALTER TABLE "session_issue_judge_calls" ADD CONSTRAINT "session_issue_judge_calls_purpose_check" CHECK ("session_issue_judge_calls"."purpose" in ('judge', 'check', 'investigate'));
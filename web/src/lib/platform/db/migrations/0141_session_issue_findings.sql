CREATE TABLE "session_issue_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"issue_kind" text NOT NULL,
	"subject_key" text NOT NULL,
	"facts_hash" text NOT NULL,
	"verdict" text NOT NULL,
	"problem" text NOT NULL,
	"cause" text,
	"check_question" text,
	"fix" jsonb,
	"read_session_ids" text[] DEFAULT '{}' NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"model" text NOT NULL,
	"spend" jsonb,
	"tier" text DEFAULT 'hypothesis' NOT NULL,
	"check_counts" jsonb,
	"judged_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_issue_findings_verdict_check" CHECK ("session_issue_findings"."verdict" in ('real', 'normal', 'unclear')),
	CONSTRAINT "session_issue_findings_tier_check" CHECK ("session_issue_findings"."tier" in ('hypothesis', 'supported'))
);
--> statement-breakpoint
CREATE TABLE "session_issue_judge_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"purpose" text DEFAULT 'judge' NOT NULL,
	"issue_kind" text NOT NULL,
	"subject_key" text NOT NULL,
	"model" text NOT NULL,
	"usd" numeric(12, 6) NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_issue_judge_calls_purpose_check" CHECK ("session_issue_judge_calls"."purpose" in ('judge', 'check')),
	CONSTRAINT "session_issue_judge_calls_status_check" CHECK ("session_issue_judge_calls"."status" in ('reserved', 'spent', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "session_issue_findings" ADD CONSTRAINT "session_issue_findings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_issue_judge_calls" ADD CONSTRAINT "session_issue_judge_calls_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "session_issue_findings_project_issue_idx" ON "session_issue_findings" USING btree ("project_id","issue_kind","subject_key");--> statement-breakpoint
CREATE INDEX "session_issue_judge_calls_project_created_idx" ON "session_issue_judge_calls" USING btree ("project_id","created_at");
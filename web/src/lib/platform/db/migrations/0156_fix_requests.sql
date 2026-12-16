CREATE TABLE "fix_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"fix_id" text NOT NULL,
	"decision" text NOT NULL,
	"fix_key" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"close_reason" text,
	"outcome" text,
	"card_id" uuid,
	"question" text NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"input" text,
	"decided_by" text,
	"decided_by_name" text,
	"decided_via" text,
	"decided_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fix_requests_decision_check" CHECK ("fix_requests"."decision" in ('approve', 'input', 'handoff')),
	CONSTRAINT "fix_requests_status_check" CHECK ("fix_requests"."status" in ('open', 'resolved', 'closed')),
	CONSTRAINT "fix_requests_close_reason_check" CHECK ("fix_requests"."close_reason" is null or "fix_requests"."close_reason" in ('obsolete', 'fix_left_review', 'withdrawn')),
	CONSTRAINT "fix_requests_outcome_check" CHECK ("fix_requests"."outcome" is null or "fix_requests"."outcome" in ('approved', 'rejected', 'input_given', 'handed_off')),
	CONSTRAINT "fix_requests_decided_via_check" CHECK ("fix_requests"."decided_via" is null or "fix_requests"."decided_via" in ('ui', 'mcp', 'slack'))
);
--> statement-breakpoint
ALTER TABLE "fix_requests" ADD CONSTRAINT "fix_requests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fix_requests" ADD CONSTRAINT "fix_requests_card_id_agent_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."agent_cards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fix_requests_project_fix_idx" ON "fix_requests" USING btree ("project_id","fix_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fix_requests_open_idx" ON "fix_requests" USING btree ("project_id","fix_id","decision") WHERE "fix_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "fix_requests_card_idx" ON "fix_requests" USING btree ("card_id");
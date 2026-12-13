ALTER TABLE "trace_session_issues" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "trace_session_issues" ADD COLUMN "archived_by" text;--> statement-breakpoint
ALTER TABLE "trace_session_issues" ADD COLUMN "fix_archived_at" timestamp with time zone;--> statement-breakpoint
UPDATE "trace_session_issues" SET "status" = 'open', "fix_archived_at" = "updated_at" WHERE "status" = 'muted';

CREATE TABLE "agent_audit_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"agent" text NOT NULL,
	"approver_id" text NOT NULL,
	"approver_name" text,
	"surface" text NOT NULL,
	"consent" text NOT NULL,
	"card_id" uuid,
	"thread_id" uuid,
	"message_id" uuid,
	"operation_id" text NOT NULL,
	"params" jsonb NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"outcome" text NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_user_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"show_resolved_by_others" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_cards" ADD COLUMN "resolved_by_name" text;--> statement-breakpoint
ALTER TABLE "agent_audit_entries" ADD CONSTRAINT "agent_audit_entries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_audit_entries" ADD CONSTRAINT "agent_audit_entries_card_id_agent_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."agent_cards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_audit_entries" ADD CONSTRAINT "agent_audit_entries_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_audit_entries_project_created_idx" ON "agent_audit_entries" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_audit_entries_card_idx" ON "agent_audit_entries" USING btree ("card_id");
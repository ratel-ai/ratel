CREATE TABLE "alert_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"text" text NOT NULL,
	"path" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivery" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"sent_to" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	CONSTRAINT "alert_notices_delivery_check" CHECK ("alert_notices"."delivery" in ('pending', 'sent', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "harness_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"day" date NOT NULL,
	"outcome" text NOT NULL,
	"code" text NOT NULL,
	"part" text,
	"run_id" uuid,
	"reason" text NOT NULL,
	"numbers" jsonb NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	CONSTRAINT "harness_decisions_outcome_check" CHECK ("harness_decisions"."outcome" in ('normal', 'started', 'blocked', 'waited')),
	CONSTRAINT "harness_decisions_part_check" CHECK ("harness_decisions"."part" in ('prompt', 'playbook'))
);
--> statement-breakpoint
ALTER TABLE "alert_notices" ADD CONSTRAINT "alert_notices_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_decisions" ADD CONSTRAINT "harness_decisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_decisions" ADD CONSTRAINT "harness_decisions_run_id_harness_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."harness_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "alert_notices_key_idx" ON "alert_notices" USING btree ("project_id","key");--> statement-breakpoint
CREATE INDEX "alert_notices_pending_idx" ON "alert_notices" USING btree ("at") WHERE "alert_notices"."delivery" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "harness_decisions_day_idx" ON "harness_decisions" USING btree ("project_id","day");
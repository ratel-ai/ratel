-- The alert investigations (ADR-0033). alert_incidents gets an index on opened_at for the
-- investigations' read of the last day's incidents. alert_incidents is a few rows per fire, so the
-- index builds at once. On a large database, run before the deploy, outside a transaction (psql
-- autocommit):
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "alert_incidents_opened_idx" ON "alert_incidents" USING btree ("opened_at");
-- If a build fails, it leaves an invalid index: drop it (DROP INDEX CONCURRENTLY), then run it again.
CREATE TABLE "alert_slack_messages" (
	"event_id" uuid NOT NULL,
	"destination_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"team_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"ts" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_slack_messages_event_id_destination_id_pk" PRIMARY KEY("event_id","destination_id")
);
--> statement-breakpoint
CREATE TABLE "alert_incident_investigations" (
	"incident_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"status" text NOT NULL,
	"skip_reason" text,
	"summary" text,
	"error" text,
	"routine_run_id" uuid,
	"thread_id" uuid,
	"cards" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "alert_incident_investigations_status_check" CHECK ("alert_incident_investigations"."status" in ('pending', 'running', 'done', 'failed', 'skipped')),
	CONSTRAINT "alert_incident_investigations_skip_check" CHECK (("alert_incident_investigations"."status" = 'skipped') = ("alert_incident_investigations"."skip_reason" is not null) and ("alert_incident_investigations"."skip_reason" is null or "alert_incident_investigations"."skip_reason" in ('triage_no_action', 'agent_off', 'not_started')))
);
--> statement-breakpoint
CREATE TABLE "alert_investigation_replies" (
	"incident_id" uuid NOT NULL,
	"destination_id" uuid NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"posted_at" timestamp with time zone,
	"ts" text,
	"error" text,
	CONSTRAINT "alert_investigation_replies_incident_id_destination_id_pk" PRIMARY KEY("incident_id","destination_id")
);
--> statement-breakpoint
ALTER TABLE "alert_slack_messages" ADD CONSTRAINT "alert_slack_messages_event_id_alert_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."alert_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_slack_messages" ADD CONSTRAINT "alert_slack_messages_destination_id_alert_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."alert_destinations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_incident_investigations" ADD CONSTRAINT "alert_incident_investigations_incident_id_alert_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."alert_incidents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_incident_investigations" ADD CONSTRAINT "alert_incident_investigations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_investigation_replies" ADD CONSTRAINT "alert_investigation_replies_incident_id_alert_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."alert_incidents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_investigation_replies" ADD CONSTRAINT "alert_investigation_replies_destination_id_alert_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."alert_destinations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alert_slack_messages_destination_idx" ON "alert_slack_messages" USING btree ("destination_id");--> statement-breakpoint
CREATE INDEX "alert_incident_investigations_project_idx" ON "alert_incident_investigations" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "alert_incident_investigations_thread_idx" ON "alert_incident_investigations" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "alert_incident_investigations_status_idx" ON "alert_incident_investigations" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "alert_incident_investigations_finished_idx" ON "alert_incident_investigations" USING btree ("finished_at") WHERE "alert_incident_investigations"."finished_at" is not null;--> statement-breakpoint
CREATE INDEX "alert_investigation_replies_destination_idx" ON "alert_investigation_replies" USING btree ("destination_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "alert_incidents_opened_idx" ON "alert_incidents" USING btree ("opened_at");
CREATE TABLE "alert_rule_dashboards" (
	"rule_id" uuid NOT NULL,
	"dashboard_id" uuid NOT NULL,
	CONSTRAINT "alert_rule_dashboards_rule_id_dashboard_id_pk" PRIMARY KEY("rule_id","dashboard_id")
);
--> statement-breakpoint
CREATE TABLE "alert_incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"rule_id" uuid,
	"rule_name" text NOT NULL,
	"query" jsonb NOT NULL,
	"operator" text NOT NULL,
	"threshold" double precision NOT NULL,
	"window_minutes" integer NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"fire_value" double precision NOT NULL,
	"peak_value" double precision NOT NULL,
	"peak_at" timestamp with time zone NOT NULL,
	"fire_event_id" uuid,
	"recovery_event_id" uuid,
	CONSTRAINT "alert_incidents_operator_check" CHECK ("alert_incidents"."operator" in ('above', 'below')),
	CONSTRAINT "alert_incidents_window_check" CHECK ("alert_incidents"."window_minutes" in (5, 15, 60, 1440)),
	CONSTRAINT "alert_incidents_resolution_check" CHECK (("alert_incidents"."resolved_at" is null and "alert_incidents"."resolution" is null) or ("alert_incidents"."resolved_at" is not null and "alert_incidents"."resolution" in ('recovered', 'rule_deleted')))
);
--> statement-breakpoint
ALTER TABLE "alert_rule_dashboards" ADD CONSTRAINT "alert_rule_dashboards_rule_id_alert_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."alert_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_rule_dashboards" ADD CONSTRAINT "alert_rule_dashboards_dashboard_id_dashboards_id_fk" FOREIGN KEY ("dashboard_id") REFERENCES "public"."dashboards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_incidents" ADD CONSTRAINT "alert_incidents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_incidents" ADD CONSTRAINT "alert_incidents_rule_id_alert_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."alert_rules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_incidents" ADD CONSTRAINT "alert_incidents_fire_event_id_alert_events_id_fk" FOREIGN KEY ("fire_event_id") REFERENCES "public"."alert_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_incidents" ADD CONSTRAINT "alert_incidents_recovery_event_id_alert_events_id_fk" FOREIGN KEY ("recovery_event_id") REFERENCES "public"."alert_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alert_rule_dashboards_dashboard_idx" ON "alert_rule_dashboards" USING btree ("dashboard_id");--> statement-breakpoint
CREATE INDEX "alert_incidents_project_idx" ON "alert_incidents" USING btree ("project_id","opened_at");--> statement-breakpoint
CREATE UNIQUE INDEX "alert_incidents_open_rule_idx" ON "alert_incidents" USING btree ("rule_id") WHERE "alert_incidents"."resolved_at" is null;--> statement-breakpoint
CREATE INDEX "alert_incidents_resolved_idx" ON "alert_incidents" USING btree ("resolved_at") WHERE "alert_incidents"."resolved_at" is not null;--> statement-breakpoint
CREATE INDEX "alert_incidents_fire_event_idx" ON "alert_incidents" USING btree ("fire_event_id");--> statement-breakpoint
CREATE INDEX "alert_incidents_recovery_event_idx" ON "alert_incidents" USING btree ("recovery_event_id");--> statement-breakpoint
-- Backfill: a rule that fires already has an open incident, from its last fire. Its peak is the
-- worse of the fire's value and the last value, at the last evaluation when the last value is
-- worse. Run again, it adds nothing.
INSERT INTO "alert_incidents" ("project_id", "rule_id", "rule_name", "query", "operator", "threshold", "window_minutes", "opened_at", "fire_value", "peak_value", "peak_at", "fire_event_id")
SELECT r."project_id", r."id", r."name", r."query", coalesce(f."operator", r."operator"), coalesce(f."threshold", r."threshold"), coalesce(f."window_minutes", r."window_minutes"),
  coalesce(f."at", r."state_changed_at", now()),
  coalesce(f."value", r."last_value", r."threshold"),
  CASE WHEN coalesce(f."operator", r."operator") = 'above'
    THEN greatest(coalesce(f."value", r."last_value", r."threshold"), coalesce(r."last_value", f."value", r."threshold"))
    ELSE least(coalesce(f."value", r."last_value", r."threshold"), coalesce(r."last_value", f."value", r."threshold")) END,
  CASE WHEN f."value" IS NOT NULL AND r."last_value" IS NOT NULL AND r."last_evaluated_at" IS NOT NULL
      AND CASE WHEN coalesce(f."operator", r."operator") = 'above' THEN r."last_value" > f."value" ELSE r."last_value" < f."value" END
    THEN r."last_evaluated_at"
    ELSE coalesce(f."at", r."state_changed_at", now()) END,
  f."id"
FROM "alert_rules" r
LEFT JOIN LATERAL (
  SELECT e."id", e."at", e."value", e."operator", e."threshold", e."window_minutes" FROM "alert_events" e
  WHERE e."rule_id" = r."id" AND e."notice" = 'fire' ORDER BY e."at" DESC, e."id" DESC LIMIT 1
) f ON true
WHERE r."firing"
ON CONFLICT ("rule_id") WHERE "resolved_at" is null DO NOTHING;

CREATE TABLE "harness_shipments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"version" integer NOT NULL,
	"shipped_by" text NOT NULL,
	"shipped_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replaced_at" timestamp with time zone,
	CONSTRAINT "harness_shipments_kind_check" CHECK ("harness_shipments"."kind" in ('prompt', 'playbook'))
);
--> statement-breakpoint
ALTER TABLE "harness_shipments" ADD CONSTRAINT "harness_shipments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_shipments" ADD CONSTRAINT "harness_shipments_candidate_id_harness_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."harness_candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "harness_shipments_candidate_idx" ON "harness_shipments" USING btree ("candidate_id","shipped_at");--> statement-breakpoint
CREATE UNIQUE INDEX "harness_shipments_playbook_version_idx" ON "harness_shipments" USING btree ("project_id","version") WHERE "harness_shipments"."kind" = 'playbook';--> statement-breakpoint
CREATE UNIQUE INDEX "harness_shipments_live_playbook_idx" ON "harness_shipments" USING btree ("project_id") WHERE "harness_shipments"."kind" = 'playbook' and "harness_shipments"."replaced_at" is null;
CREATE TABLE "harness_live_spend" (
	"project_id" uuid NOT NULL,
	"day" date NOT NULL,
	"usd" double precision DEFAULT 0 NOT NULL,
	CONSTRAINT "harness_live_spend_project_id_day_pk" PRIMARY KEY("project_id","day")
);
--> statement-breakpoint
CREATE TABLE "harness_live_tasks" (
	"project_id" uuid NOT NULL,
	"trace_id" text NOT NULL,
	"day" date NOT NULL,
	"chosen_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	CONSTRAINT "harness_live_tasks_project_id_trace_id_pk" PRIMARY KEY("project_id","trace_id")
);
--> statement-breakpoint
CREATE TABLE "harness_settings" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"prompt" boolean DEFAULT false NOT NULL,
	"playbook" boolean DEFAULT false NOT NULL,
	"monthly_limit_usd" double precision NOT NULL,
	"on_since" timestamp with time zone,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "harness_settings_limit_check" CHECK ("harness_settings"."monthly_limit_usd" >= 0)
);
--> statement-breakpoint
ALTER TABLE "harness_runs" ADD COLUMN "rules" jsonb;--> statement-breakpoint
ALTER TABLE "harness_runs" ADD COLUMN "cost_reported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "harness_live_spend" ADD CONSTRAINT "harness_live_spend_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_live_tasks" ADD CONSTRAINT "harness_live_tasks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_settings" ADD CONSTRAINT "harness_settings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "harness_live_tasks_day_idx" ON "harness_live_tasks" USING btree ("project_id","day");--> statement-breakpoint
CREATE INDEX "harness_live_tasks_open_idx" ON "harness_live_tasks" USING btree ("project_id","chosen_at") WHERE "harness_live_tasks"."done_at" is null;--> statement-breakpoint
-- The runs from before this column cost nothing to an edition.
UPDATE "harness_runs" SET "cost_reported_at" = now() WHERE "finished_at" IS NOT NULL;

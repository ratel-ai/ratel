-- RTL-2192: the bookkeeping of the telemetry store in ClickHouse (ADR-0024). Each telemetry write
-- goes to Postgres and then at once to ClickHouse. telemetry_backfills is each project's backfill and
-- the day it does next; telemetry_project_deletes the deleted projects whose ClickHouse rows are
-- still to delete; telemetry_copy_runs when the reconciles and the ClickHouse retention last ran;
-- telemetry_write_failures the ClickHouse writes that failed after their tries, per table.
CREATE TABLE "telemetry_backfills" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"newest_day" date NOT NULL,
	"oldest_day" date NOT NULL,
	"next_day" date,
	"rows_copied" bigint DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "telemetry_copy_runs" (
	"name" text PRIMARY KEY NOT NULL,
	"ran_at" timestamp with time zone NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "telemetry_project_deletes" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "telemetry_write_failures" (
	"table_name" text PRIMARY KEY NOT NULL,
	"failures" bigint DEFAULT 0 NOT NULL,
	"rows" bigint DEFAULT 0 NOT NULL,
	"last_failed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "telemetry_backfills" ADD CONSTRAINT "telemetry_backfills_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
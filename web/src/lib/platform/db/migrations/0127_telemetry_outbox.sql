-- RTL-2157: the ClickHouse copy (ADR-0024). telemetry_outbox holds the keys of telemetry rows a
-- writer changed (markChanged, in the writer's transaction); telemetry_copy_cursors holds where the
-- cursor copies of otel_spans and otel_logs are. Both stay empty without a ClickHouse URL.
CREATE TABLE "telemetry_copy_cursors" (
	"step" text PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"row_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "telemetry_outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"table_name" text NOT NULL,
	"project_id" uuid NOT NULL,
	"row_key" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "telemetry_outbox_table_id_idx" ON "telemetry_outbox" USING btree ("table_name","id");
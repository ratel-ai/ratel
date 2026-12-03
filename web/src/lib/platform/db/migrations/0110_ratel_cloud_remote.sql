-- The smoke check of a version finds the version by the hash of its run token. The migration runs
-- in a transaction, so its CREATE INDEX cannot be CONCURRENTLY and would block the writes to
-- sandbox_versions while it builds. On a large table, run these on production before the deploy,
-- outside a transaction (psql autocommit); the new column is nullable with no default, so adding it
-- does not rewrite the table:
--   ALTER TABLE "sandbox_versions" ADD COLUMN IF NOT EXISTS "smoke_token_hash" text;
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sandbox_versions_smoke_token_hash_idx" ON "sandbox_versions" USING btree ("smoke_token_hash");
-- The ALTER TABLE ... ADD COLUMN and the CREATE UNIQUE INDEX below are then no-ops.
CREATE TABLE "ratel_cloud_project_settings" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"simulated" boolean DEFAULT false NOT NULL,
	"turned_on_by" text,
	"turned_on_at" timestamp with time zone,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sandbox_versions" ADD COLUMN IF NOT EXISTS "smoke_token_hash" text;--> statement-breakpoint
ALTER TABLE "ratel_cloud_project_settings" ADD CONSTRAINT "ratel_cloud_project_settings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sandbox_versions_smoke_token_hash_idx" ON "sandbox_versions" USING btree ("smoke_token_hash");
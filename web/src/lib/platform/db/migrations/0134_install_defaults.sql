-- RTL-1081 (D11): defaults this install decides once. data_retention is on for a database with no
-- project yet (a new install) and off for one upgraded with data, so an upgrade never starts
-- deleting spans and logs the operator did not ask to delete. DATA_RETENTION_ENABLED overrides it.
CREATE TABLE "install_defaults" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
INSERT INTO "install_defaults" ("key", "value")
SELECT 'data_retention', CASE WHEN EXISTS (SELECT 1 FROM "projects") THEN 'off' ELSE 'on' END
ON CONFLICT ("key") DO NOTHING;

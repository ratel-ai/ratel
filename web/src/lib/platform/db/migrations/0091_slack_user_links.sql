CREATE TABLE "slack_user_links" (
	"organization_id" uuid NOT NULL,
	"team_id" text NOT NULL,
	"slack_user_id" text NOT NULL,
	"user_id" text NOT NULL,
	"user_name" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_user_links_organization_id_team_id_slack_user_id_pk" PRIMARY KEY("organization_id","team_id","slack_user_id")
);
--> statement-breakpoint
ALTER TABLE "slack_apps" ADD COLUMN "sealed_signing_secret" text;
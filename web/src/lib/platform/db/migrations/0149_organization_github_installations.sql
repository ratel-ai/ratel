CREATE TABLE "github_installation_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"installations" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization_github_installations" (
	"organization_id" uuid NOT NULL,
	"installation_id" bigint NOT NULL,
	"account" text NOT NULL,
	"repository_ids" bigint[] DEFAULT '{}' NOT NULL,
	"push_repository_ids" bigint[] DEFAULT '{}' NOT NULL,
	"granted_by" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_github_installations_organization_id_installation_id_pk" PRIMARY KEY("organization_id","installation_id")
);
--> statement-breakpoint
ALTER TABLE "github_installation_offers" ADD CONSTRAINT "github_installation_offers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "github_installation_offers_expires_idx" ON "github_installation_offers" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "organization_github_installations_installation_idx" ON "organization_github_installations" USING btree ("installation_id");
CREATE TABLE "project_github_installations" (
	"project_id" uuid NOT NULL,
	"installation_id" bigint NOT NULL,
	"account" text NOT NULL,
	"repository_ids" bigint[] DEFAULT '{}' NOT NULL,
	"granted_by" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_github_installations_project_id_installation_id_pk" PRIMARY KEY("project_id","installation_id")
);
--> statement-breakpoint
ALTER TABLE "project_github_installations" ADD CONSTRAINT "project_github_installations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_github_installations_installation_idx" ON "project_github_installations" USING btree ("installation_id");
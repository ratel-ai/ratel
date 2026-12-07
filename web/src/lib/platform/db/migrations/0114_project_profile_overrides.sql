CREATE TABLE "project_profile_overrides" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"watch" text,
	"content" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_profile_overrides" ADD CONSTRAINT "project_profile_overrides_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
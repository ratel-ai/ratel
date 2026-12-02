CREATE TABLE "ratel_cloud_project_settings" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"simulated" boolean DEFAULT false NOT NULL,
	"turned_on_by" text,
	"turned_on_at" timestamp with time zone,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ratel_cloud_project_settings" ADD CONSTRAINT "ratel_cloud_project_settings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
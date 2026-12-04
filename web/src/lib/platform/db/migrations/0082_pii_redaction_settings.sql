CREATE TABLE "pii_redaction_settings" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"preset" text DEFAULT 'standard' NOT NULL,
	"overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"mask_style" text DEFAULT 'label' NOT NULL,
	"custom_rules" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"hash_salt" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text
);
--> statement-breakpoint
ALTER TABLE "pii_redaction_settings" ADD CONSTRAINT "pii_redaction_settings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
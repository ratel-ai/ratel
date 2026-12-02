CREATE TABLE "code_agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" bigint NOT NULL,
	"folder" text NOT NULL,
	"language" text NOT NULL,
	"name" text NOT NULL,
	"entry_point" text NOT NULL,
	"framework" text NOT NULL,
	"model" text,
	"prompts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"dockerfile_path" text,
	"config_path" text,
	"detected_at_sha" text NOT NULL,
	"sandbox_path" text,
	"status" text NOT NULL,
	"manual" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "code_agents" ADD CONSTRAINT "code_agents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "code_agents_folder_idx" ON "code_agents" USING btree ("project_id","repository_id","language","folder");
CREATE TABLE "code_mcp_server_links" (
	"server_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"server_key" text,
	"source" text NOT NULL,
	"confidence" double precision NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "code_mcp_servers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" bigint NOT NULL,
	"folder" text NOT NULL,
	"language" text NOT NULL,
	"entry_point" text NOT NULL,
	"name" text,
	"package_name" text,
	"framework" text NOT NULL,
	"transports" text[] DEFAULT '{}' NOT NULL,
	"tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"possible_tools" text[] DEFAULT '{}' NOT NULL,
	"dynamic_tools" boolean DEFAULT false NOT NULL,
	"dockerfile_path" text,
	"status" text NOT NULL,
	"unlinked" jsonb,
	"detected_at_sha" text NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "code_mcp_server_links" ADD CONSTRAINT "code_mcp_server_links_server_id_code_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."code_mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_mcp_server_links" ADD CONSTRAINT "code_mcp_server_links_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_mcp_servers" ADD CONSTRAINT "code_mcp_servers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "code_mcp_server_links_key_idx" ON "code_mcp_server_links" USING btree ("project_id","server_key") WHERE "code_mcp_server_links"."server_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "code_mcp_servers_entry_idx" ON "code_mcp_servers" USING btree ("project_id","repository_id","language","folder","entry_point");
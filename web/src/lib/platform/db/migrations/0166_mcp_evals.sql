CREATE TABLE "mcp_eval_host_permits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"server_id" uuid NOT NULL,
	"host" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"permitted_by" text NOT NULL,
	"permitted_at" timestamp with time zone NOT NULL,
	"revoked_by" text,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "mcp_eval_servers" (
	"server_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"profile" jsonb,
	"profile_by" text,
	"profile_at" timestamp with time zone,
	"build_sha" text,
	"build_asked_at" timestamp with time zone,
	"build_error" text,
	"check_run_id" uuid,
	"tools" jsonb,
	"checked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "mcp_eval_host_permits" ADD CONSTRAINT "mcp_eval_host_permits_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_eval_host_permits" ADD CONSTRAINT "mcp_eval_host_permits_server_id_code_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."code_mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_eval_servers" ADD CONSTRAINT "mcp_eval_servers_server_id_code_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."code_mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_eval_servers" ADD CONSTRAINT "mcp_eval_servers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_eval_host_permits_active_idx" ON "mcp_eval_host_permits" USING btree ("server_id","host") WHERE "mcp_eval_host_permits"."active";--> statement-breakpoint
CREATE INDEX "mcp_eval_servers_project_idx" ON "mcp_eval_servers" USING btree ("project_id");
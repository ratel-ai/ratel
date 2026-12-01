CREATE TABLE "code_agent_links" (
	"code_agent_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"agent_key" text NOT NULL,
	"source" text NOT NULL,
	"confidence" double precision NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "code_agent_links" ADD CONSTRAINT "code_agent_links_code_agent_id_code_agents_id_fk" FOREIGN KEY ("code_agent_id") REFERENCES "public"."code_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_agent_links" ADD CONSTRAINT "code_agent_links_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
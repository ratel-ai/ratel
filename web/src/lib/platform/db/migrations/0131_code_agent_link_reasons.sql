CREATE TABLE "code_agent_link_conflicts" (
	"code_agent_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "code_agent_links" ADD COLUMN "reasons" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "code_agent_links" ADD COLUMN "sub_agents" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "code_agent_link_conflicts" ADD CONSTRAINT "code_agent_link_conflicts_code_agent_id_code_agents_id_fk" FOREIGN KEY ("code_agent_id") REFERENCES "public"."code_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_agent_link_conflicts" ADD CONSTRAINT "code_agent_link_conflicts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
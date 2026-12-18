CREATE TABLE "mcp_show_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner" text NOT NULL,
	"chat" text NOT NULL,
	"project_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"title" text,
	"blocks" jsonb NOT NULL,
	"lines" jsonb NOT NULL,
	"pinned_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_show_cards" ADD CONSTRAINT "mcp_show_cards_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_show_cards_owner_idx" ON "mcp_show_cards" USING btree ("owner","updated_at");
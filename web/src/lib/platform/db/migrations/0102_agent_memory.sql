CREATE TABLE "agent_memory_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"user_id" text,
	"kind" text NOT NULL,
	"content" text NOT NULL,
	"source" text NOT NULL,
	"source_id" uuid,
	"finding_key" text,
	"signal" text,
	"confidence" double precision NOT NULL,
	"author_id" text NOT NULL,
	"author_name" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_memory_items" ADD CONSTRAINT "agent_memory_items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_memory_items_project_idx" ON "agent_memory_items" USING btree ("project_id","scope","user_id");--> statement-breakpoint
CREATE INDEX "agent_memory_items_finding_idx" ON "agent_memory_items" USING btree ("project_id","finding_key") WHERE "agent_memory_items"."finding_key" is not null;
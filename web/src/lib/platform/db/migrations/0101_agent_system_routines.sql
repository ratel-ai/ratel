CREATE TABLE "agent_scorer_watch" (
	"project_id" uuid NOT NULL,
	"scorer_id" uuid NOT NULL,
	"name" text NOT NULL,
	"scorer_updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_scorer_watch_project_id_scorer_id_pk" PRIMARY KEY("project_id","scorer_id")
);
--> statement-breakpoint
ALTER TABLE "agent_routines" ADD COLUMN "system_key" text;--> statement-breakpoint
ALTER TABLE "agent_scorer_watch" ADD CONSTRAINT "agent_scorer_watch_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_routines_project_system_key" ON "agent_routines" USING btree ("project_id","system_key") WHERE "agent_routines"."system_key" is not null;
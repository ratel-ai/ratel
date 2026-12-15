CREATE TABLE "trace_event_commits" (
	"project_id" uuid NOT NULL,
	"write_stamp" text NOT NULL,
	"committed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trace_event_commits_project_id_write_stamp_pk" PRIMARY KEY("project_id","write_stamp")
);
--> statement-breakpoint
ALTER TABLE "trace_event_commits" ADD CONSTRAINT "trace_event_commits_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trace_event_commits_committed_at_idx" ON "trace_event_commits" USING btree ("committed_at");
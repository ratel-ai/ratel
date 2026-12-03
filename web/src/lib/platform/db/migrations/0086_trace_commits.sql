CREATE TABLE "trace_commits" (
	"project_id" uuid NOT NULL,
	"trace_id" text NOT NULL,
	"sha" text NOT NULL,
	"source" text NOT NULL,
	"confidence" double precision NOT NULL,
	"repository_id" bigint,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trace_commits_project_id_trace_id_pk" PRIMARY KEY("project_id","trace_id")
);
--> statement-breakpoint
ALTER TABLE "trace_commits" ADD CONSTRAINT "trace_commits_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
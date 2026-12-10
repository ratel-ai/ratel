CREATE TABLE "project_attribute_mappings" (
	"project_id" uuid NOT NULL,
	"concept" text NOT NULL,
	"keys" text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_attribute_mappings_project_id_concept_pk" PRIMARY KEY("project_id","concept"),
	CONSTRAINT "project_attribute_mappings_keys_check" CHECK (cardinality("project_attribute_mappings"."keys") > 0)
);
--> statement-breakpoint
ALTER TABLE "otel_spans" ADD COLUMN "session_key_rank" smallint;--> statement-breakpoint
ALTER TABLE "project_attribute_mappings" ADD CONSTRAINT "project_attribute_mappings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
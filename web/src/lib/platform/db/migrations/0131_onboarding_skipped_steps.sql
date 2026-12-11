-- The onboarding steps a project skipped: the only state the onboarding flow stores; every other
-- step state is read from the project's data (lib/console/onboarding/flow).
CREATE TABLE "onboarding_skipped_steps" (
	"project_id" uuid NOT NULL,
	"step" text NOT NULL,
	"skipped_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_skipped_steps_project_id_step_pk" PRIMARY KEY("project_id","step")
);
--> statement-breakpoint
ALTER TABLE "onboarding_skipped_steps" ADD CONSTRAINT "onboarding_skipped_steps_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;

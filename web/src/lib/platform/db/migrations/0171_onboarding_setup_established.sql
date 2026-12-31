-- The setup of a project is cards on its Overview now (ADR-0040). A project that has runs already is
-- set up: it gets the mark that keeps these cards away. Additive, and safe to run again.
INSERT INTO "onboarding_skipped_steps" ("project_id", "step")
SELECT "id", 'setup:established' FROM "projects" WHERE "trace_turns_built_through" IS NOT NULL
ON CONFLICT DO NOTHING;

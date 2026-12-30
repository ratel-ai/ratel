ALTER TABLE "harness_runs" ADD COLUMN "base_playbook" jsonb;--> statement-breakpoint
ALTER TABLE "harness_runs" ADD COLUMN "base_playbook_version" integer;--> statement-breakpoint
ALTER TABLE "harness_runs" ADD COLUMN "part" text;--> statement-breakpoint
ALTER TABLE "harness_runs" ADD CONSTRAINT "harness_runs_part_check" CHECK ("harness_runs"."part" in ('prompt', 'playbook'));--> statement-breakpoint
ALTER TABLE "harness_runs" ADD CONSTRAINT "harness_runs_base_playbook_check" CHECK (("harness_runs"."base_playbook" is null) = ("harness_runs"."base_playbook_version" is null));
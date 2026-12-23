ALTER TABLE "eval_experiments" ALTER COLUMN "sandbox_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_definition_versions" ADD COLUMN "target_kind" text DEFAULT 'sandbox' NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_definition_versions" ADD COLUMN "mcp_server_id" uuid;--> statement-breakpoint
ALTER TABLE "eval_experiments" ADD COLUMN "target_kind" text DEFAULT 'sandbox' NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_experiments" ADD COLUMN "mcp_server_id" uuid;--> statement-breakpoint
ALTER TABLE "eval_definition_versions" ADD CONSTRAINT "eval_definition_versions_target_check" CHECK (("eval_definition_versions"."target_kind" = 'sandbox') = ("eval_definition_versions"."mcp_server_id" is null));--> statement-breakpoint
ALTER TABLE "eval_experiments" ADD CONSTRAINT "eval_experiments_target_check" CHECK (case when "eval_experiments"."target_kind" = 'sandbox' then "eval_experiments"."mcp_server_id" is null and "eval_experiments"."sandbox_name" is not null else "eval_experiments"."mcp_server_id" is not null and "eval_experiments"."sandbox_name" is null end);
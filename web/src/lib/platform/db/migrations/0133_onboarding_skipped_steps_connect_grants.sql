-- ratel connect (agentConnect): one row per connect code or device-flow request, used once. Only
-- hashes of the codes are stored; api_key_id is the key it issued, with the scopes the code was
-- minted with (null: the ingest preset). onboarding_skipped_steps: the steps a project skipped,
-- the only state the onboarding flow stores (lib/console/onboarding/flow).
CREATE TABLE "connect_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"secret_hash" text NOT NULL,
	"user_code" text,
	"project_id" uuid,
	"client" text,
	"host" text,
	"requested_from" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"used_at" timestamp with time zone,
	"used_from" text,
	"api_key_id" uuid,
	"scopes" text[]
);
--> statement-breakpoint
CREATE TABLE "onboarding_skipped_steps" (
	"project_id" uuid NOT NULL,
	"step" text NOT NULL,
	"skipped_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_skipped_steps_project_id_step_pk" PRIMARY KEY("project_id","step")
);
--> statement-breakpoint
ALTER TABLE "connect_grants" ADD CONSTRAINT "connect_grants_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connect_grants" ADD CONSTRAINT "connect_grants_api_key_id_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_skipped_steps" ADD CONSTRAINT "onboarding_skipped_steps_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connect_grants_secret_hash_idx" ON "connect_grants" USING btree ("secret_hash");--> statement-breakpoint
CREATE INDEX "connect_grants_user_code_idx" ON "connect_grants" USING btree ("user_code");--> statement-breakpoint
CREATE INDEX "connect_grants_api_key_id_idx" ON "connect_grants" USING btree ("api_key_id");--> statement-breakpoint
CREATE INDEX "connect_grants_project_id_idx" ON "connect_grants" USING btree ("project_id");
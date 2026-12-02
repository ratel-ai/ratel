CREATE TABLE "agent_card_links" (
	"from_card_id" uuid NOT NULL,
	"to_card_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_card_links_from_card_id_to_card_id_kind_pk" PRIMARY KEY("from_card_id","to_card_id","kind")
);
--> statement-breakpoint
CREATE TABLE "agent_card_user_states" (
	"card_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"status" text NOT NULL,
	"deferred_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_card_user_states_card_id_user_id_pk" PRIMARY KEY("card_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "agent_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"agent" text DEFAULT 'project' NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"outcome" text,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"why" text,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"visual" jsonb,
	"action" jsonb,
	"dedupe_key" text,
	"thread_id" uuid NOT NULL,
	"run_job_id" uuid,
	"findings" integer DEFAULT 1 NOT NULL,
	"resolved_by" text,
	"resolved_via" text,
	"resolved_at" timestamp with time zone,
	"feedback" text,
	"failure" text,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_card_links" ADD CONSTRAINT "agent_card_links_from_card_id_agent_cards_id_fk" FOREIGN KEY ("from_card_id") REFERENCES "public"."agent_cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_card_links" ADD CONSTRAINT "agent_card_links_to_card_id_agent_cards_id_fk" FOREIGN KEY ("to_card_id") REFERENCES "public"."agent_cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_card_user_states" ADD CONSTRAINT "agent_card_user_states_card_id_agent_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."agent_cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_cards" ADD CONSTRAINT "agent_cards_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_cards" ADD CONSTRAINT "agent_cards_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_card_links_to_idx" ON "agent_card_links" USING btree ("to_card_id");--> statement-breakpoint
CREATE INDEX "agent_card_user_states_user_idx" ON "agent_card_user_states" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "agent_cards_project_status_idx" ON "agent_cards" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "agent_cards_project_created_idx" ON "agent_cards" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_cards_live_dedupe_key" ON "agent_cards" USING btree ("project_id","dedupe_key") WHERE "agent_cards"."status" in ('open', 'applying') and "agent_cards"."dedupe_key" is not null;
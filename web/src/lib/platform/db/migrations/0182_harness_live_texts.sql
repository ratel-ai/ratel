CREATE TABLE "harness_live_texts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"prompt_id" uuid,
	"how" text NOT NULL,
	"match" text,
	"version" integer,
	"edited_text" text,
	"live_at" timestamp with time zone NOT NULL,
	"live_by" text,
	"ended_at" timestamp with time zone,
	"ended_how" text,
	"verdict" text,
	"sides" jsonb,
	"compared_at" timestamp with time zone,
	CONSTRAINT "harness_live_texts_kind_check" CHECK ("harness_live_texts"."kind" in ('prompt', 'playbook')),
	CONSTRAINT "harness_live_texts_how_check" CHECK ("harness_live_texts"."how" in ('shipped', 'seen', 'marked')),
	CONSTRAINT "harness_live_texts_ended_check" CHECK (("harness_live_texts"."ended_at" is null) = ("harness_live_texts"."ended_how" is null)),
	CONSTRAINT "harness_live_texts_verdict_check" CHECK ("harness_live_texts"."verdict" in ('better', 'no_change', 'worse', 'not_enough_data'))
);
--> statement-breakpoint
ALTER TABLE "harness_candidates" ADD COLUMN "looked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "harness_candidates" ADD COLUMN "looked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "harness_live_texts" ADD CONSTRAINT "harness_live_texts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_live_texts" ADD CONSTRAINT "harness_live_texts_candidate_id_harness_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."harness_candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_live_texts" ADD CONSTRAINT "harness_live_texts_run_id_harness_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."harness_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harness_live_texts" ADD CONSTRAINT "harness_live_texts_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "harness_live_texts_project_idx" ON "harness_live_texts" USING btree ("project_id","live_at");--> statement-breakpoint
CREATE INDEX "harness_live_texts_candidate_idx" ON "harness_live_texts" USING btree ("candidate_id","live_at");--> statement-breakpoint
CREATE UNIQUE INDEX "harness_live_texts_open_idx" ON "harness_live_texts" USING btree ("project_id","kind",coalesce("prompt_id", '00000000-0000-0000-0000-000000000000')) WHERE "harness_live_texts"."ended_at" is null;--> statement-breakpoint
-- What Ratel shipped before: a prompt ended when the Catalog got its next version, by any person.
INSERT INTO "harness_live_texts" ("project_id", "candidate_id", "run_id", "kind", "prompt_id", "how", "version", "live_at", "live_by", "ended_at", "ended_how")
SELECT s."project_id", s."candidate_id", c."run_id", s."kind", p."id", 'shipped', s."version", s."shipped_at", s."shipped_by",
	coalesce(s."replaced_at", next."at"),
	CASE WHEN s."replaced_at" IS NULL AND next."at" IS NULL THEN NULL
		WHEN s."kind" = 'playbook' AND NOT EXISTS (
			SELECT 1 FROM "harness_shipments" later
			WHERE later."project_id" = s."project_id" AND later."kind" = 'playbook' AND later."shipped_at" = s."replaced_at"
		) THEN 'taken_back'
		ELSE 'replaced' END
FROM "harness_shipments" s
JOIN "harness_candidates" c ON c."id" = s."candidate_id"
JOIN "harness_runs" r ON r."id" = c."run_id"
LEFT JOIN "prompts" p ON s."kind" = 'prompt' AND p."id" = r."prompt_id"
LEFT JOIN LATERAL (
	SELECT coalesce(min(v."created_at"), now()) AS "at" FROM "prompt_versions" v
	WHERE v."prompt_id" = p."id" AND v."version" > s."version"
	HAVING p."version" <> s."version"
) next ON true
WHERE s."kind" = 'playbook' OR p."id" IS NOT NULL;

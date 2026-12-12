CREATE TABLE "local_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "local_invites_role" CHECK ("local_invites"."role" in ('admin', 'member'))
);
--> statement-breakpoint
ALTER TABLE "local_invites" ADD CONSTRAINT "local_invites_created_by_local_accounts_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."local_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "local_invites_token_hash_idx" ON "local_invites" USING btree ("token_hash");
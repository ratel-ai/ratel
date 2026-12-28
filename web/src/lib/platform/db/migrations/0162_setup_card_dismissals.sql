CREATE TABLE "agent_setup_card_dismissals" (
	"organization_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"card" text NOT NULL,
	"dismissed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_setup_card_dismissals_organization_id_user_id_card_pk" PRIMARY KEY("organization_id","user_id","card")
);

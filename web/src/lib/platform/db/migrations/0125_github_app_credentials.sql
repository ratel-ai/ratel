-- RAT-1063: the GitHub App an admin creates from Settings > Repositories (GitHub's manifest flow).
-- One row per install; the private key and the secrets are sealed with RATEL_SECRET_KEY.
CREATE TABLE "github_app_credentials" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"slug" text NOT NULL,
	"client_id" text NOT NULL,
	"sealed_private_key" text NOT NULL,
	"sealed_client_secret" text NOT NULL,
	"sealed_webhook_secret" text NOT NULL,
	"html_url" text NOT NULL,
	"owner" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

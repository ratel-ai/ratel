import { eq } from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import { openSecret, sealSecret } from "@/lib/platform/secret-box";
import { githubAppCredentials } from "../schema";
import type { CreatedGitHubApp } from "./manifest";

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert">;

/** The one row of an install. */
const ROW_ID = "default";

/** Each secret is bound to its column, so a value moved to another column does not open. */
function binding(column: "private_key" | "client_secret" | "webhook_secret"): string {
  return `github_app_credentials:${ROW_ID}:${column}`;
}

/** The App created from the console, opened. Null when none was created. */
export async function readStoredGitHubApp(
  db: Db,
  key?: string,
): Promise<(CreatedGitHubApp & { createdBy: string; createdAt: Date }) | null> {
  const [row] = await db
    .select()
    .from(githubAppCredentials)
    .where(eq(githubAppCredentials.id, ROW_ID));
  if (!row) return null;
  return {
    appId: row.appId,
    slug: row.slug,
    clientId: row.clientId,
    privateKey: openSecret(row.sealedPrivateKey, binding("private_key"), key),
    clientSecret: openSecret(row.sealedClientSecret, binding("client_secret"), key),
    webhookSecret: openSecret(row.sealedWebhookSecret, binding("webhook_secret"), key),
    htmlUrl: row.htmlUrl,
    owner: row.owner,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

/** Stores a created App, sealed. A second App replaces the first. */
export async function saveStoredGitHubApp(
  app: CreatedGitHubApp,
  createdBy: string,
  db: Db,
  key?: string,
): Promise<void> {
  const values = {
    appId: app.appId,
    slug: app.slug,
    clientId: app.clientId,
    sealedPrivateKey: sealSecret(app.privateKey, binding("private_key"), key),
    sealedClientSecret: sealSecret(app.clientSecret, binding("client_secret"), key),
    sealedWebhookSecret: sealSecret(app.webhookSecret, binding("webhook_secret"), key),
    htmlUrl: app.htmlUrl,
    owner: app.owner,
    createdBy,
    createdAt: new Date(),
  };
  await db
    .insert(githubAppCredentials)
    .values({ id: ROW_ID, ...values })
    .onConflictDoUpdate({ target: githubAppCredentials.id, set: values });
}

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import * as repositories from "../schema";
import { readStoredGitHubApp, saveStoredGitHubApp } from "./credentials-store";
import type { CreatedGitHubApp } from "./manifest";

const KEY = "a".repeat(40);
const APP: CreatedGitHubApp = {
  appId: "123",
  slug: "ratel-acme",
  clientId: "Iv1.abc",
  clientSecret: "client-secret-value",
  webhookSecret: "webhook-secret-value",
  privateKey: "-----BEGIN RSA PRIVATE KEY-----\nkey-body\n-----END RSA PRIVATE KEY-----\n",
  htmlUrl: "https://github.com/apps/ratel-acme",
  owner: "acme",
};

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: repositories }) as unknown as ReturnType<typeof getDb>;
});

after(async () => {
  await client.close();
});

test("nothing stored reads as null", async () => {
  assert.equal(await readStoredGitHubApp(db, KEY), null);
});

test("the App is stored sealed and opens with the same key", async () => {
  await saveStoredGitHubApp(APP, "user_1", db, KEY);
  const raw = await client.query<Record<string, string>>("SELECT * FROM github_app_credentials");
  assert.equal(raw.rows.length, 1);
  const text = JSON.stringify(raw.rows[0]);
  for (const secret of ["key-body", APP.clientSecret, APP.webhookSecret]) {
    assert.ok(!text.includes(secret), "a secret is stored in the clear");
  }
  const read = await readStoredGitHubApp(db, KEY);
  assert.ok(read);
  assert.equal(read.privateKey, APP.privateKey);
  assert.equal(read.clientSecret, APP.clientSecret);
  assert.equal(read.webhookSecret, APP.webhookSecret);
  assert.equal(read.slug, APP.slug);
  assert.equal(read.createdBy, "user_1");
});

test("another key does not open it, and a new App replaces the old one", async () => {
  await assert.rejects(readStoredGitHubApp(db, "b".repeat(40)), /cannot be opened/);
  await saveStoredGitHubApp({ ...APP, appId: "456", slug: "ratel-two" }, "user_2", db, KEY);
  const raw = await client.query("SELECT id FROM github_app_credentials");
  assert.equal(raw.rows.length, 1);
  assert.equal((await readStoredGitHubApp(db, KEY))?.appId, "456");
});

test("a sealed value moved to another column does not open", async () => {
  await client.query(
    "UPDATE github_app_credentials SET sealed_client_secret = sealed_webhook_secret",
  );
  await assert.rejects(readStoredGitHubApp(db, KEY), /cannot be opened/);
});

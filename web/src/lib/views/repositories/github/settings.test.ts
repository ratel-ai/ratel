import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeGitHubAppSettings } from "./settings";

const STORED = {
  appId: "stored-id",
  slug: "stored-slug",
  privateKey: "stored-pem",
  clientId: "stored-client",
  clientSecret: "stored-client-secret",
  webhookSecret: "stored-hook",
};

test("with no env, the App created in the console is used", () => {
  assert.deepEqual(mergeGitHubAppSettings({}, STORED), {
    appId: "stored-id",
    appSlug: "stored-slug",
    privateKey: "stored-pem",
    clientId: "stored-client",
    clientSecret: "stored-client-secret",
    webhookSecret: "stored-hook",
    source: "stored",
  });
});

test("each env variable that is set wins over its stored value", () => {
  const merged = mergeGitHubAppSettings(
    { appId: "env-id", privateKey: "env-pem", webhookSecret: "env-hook" },
    STORED,
  );
  assert.equal(merged.appId, "env-id");
  assert.equal(merged.privateKey, "env-pem");
  assert.equal(merged.webhookSecret, "env-hook");
  assert.equal(merged.appSlug, "stored-slug");
  assert.equal(merged.source, "env");
});

test("an empty env value does not hide the stored one", () => {
  assert.equal(mergeGitHubAppSettings({ appId: "" }, STORED).appId, "stored-id");
});

test("nothing set and nothing stored: not set up", () => {
  assert.deepEqual(mergeGitHubAppSettings({}, null), {
    appId: undefined,
    appSlug: undefined,
    privateKey: undefined,
    clientId: undefined,
    clientSecret: undefined,
    webhookSecret: undefined,
    source: "none",
  });
});

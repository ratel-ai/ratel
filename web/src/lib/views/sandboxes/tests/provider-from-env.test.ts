import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import {
  sandboxDeploymentId,
  sandboxProvider,
  sandboxProviderConfigured,
  sandboxProviderKind,
} from "../adapters/provider-from-env";

const idOf = (env: Record<string, string>) => sandboxDeploymentId(resolveConfig({ env }));

test("the deployment id is SANDBOX_DEPLOYMENT_ID when it is set", () => {
  assert.equal(
    idOf({ SANDBOX_DEPLOYMENT_ID: "staging-eu", APP_PUBLIC_URL: "https://a.example" }),
    "staging-eu",
  );
});

test("with no SANDBOX_DEPLOYMENT_ID, the id comes from the public URL, else the base URL, and is stable", () => {
  const prod = idOf({ APP_PUBLIC_URL: "https://ratel.example" });
  assert.match(prod, /^[a-f0-9]{16}$/);
  assert.equal(idOf({ APP_PUBLIC_URL: "https://ratel.example" }), prod);
  assert.notEqual(idOf({ APP_PUBLIC_URL: "https://staging.ratel.example" }), prod);
  assert.notEqual(idOf({ BASE_URL: "http://localhost:3001" }), idOf({}));
});

test("a SANDBOX_DEPLOYMENT_ID that is not a plain label value is refused", () => {
  assert.throws(() => idOf({ SANDBOX_DEPLOYMENT_ID: "has space=1" }), /SANDBOX_DEPLOYMENT_ID/);
});

const kindOf = (env: Record<string, string>, nodeEnv = "development") =>
  sandboxProviderKind(resolveConfig({ env }), nodeEnv);

test("SANDBOX_PROVIDER=local-docker picks the local Docker provider outside production", () => {
  assert.deepEqual(kindOf({ SANDBOX_PROVIDER: "local-docker" }), { kind: "local-docker" });
  assert.deepEqual(kindOf({ SANDBOX_PROVIDER: "local-docker" }, "test"), { kind: "local-docker" });
  const config = resolveConfig({ env: { SANDBOX_PROVIDER: "local-docker" } });
  assert.ok(sandboxProvider(config, "development"));
  assert.equal(sandboxProviderConfigured(config, "development"), true);
});

test("local-docker is refused in production, and the provider is not set up", () => {
  const refused = kindOf({ SANDBOX_PROVIDER: "local-docker", BOAT_API_KEY: "k" }, "production");
  assert.equal(refused.kind, "refused");
  const config = resolveConfig({ env: { SANDBOX_PROVIDER: "local-docker" } });
  assert.equal(sandboxProvider(config, "production"), null);
  assert.equal(sandboxProviderConfigured(config, "production"), false);
});

test("the Cloud composition runs local-docker only on a development server (next dev)", () => {
  const env = { SANDBOX_PROVIDER: "local-docker", RATEL_COMPOSITION: "cloud" };
  assert.deepEqual(kindOf(env, "development"), { kind: "local-docker" });
  assert.ok(sandboxProvider(resolveConfig({ env }), "development"));
  for (const nodeEnv of ["production", "test", undefined]) {
    const picked = sandboxProviderKind(resolveConfig({ env }), nodeEnv);
    assert.equal(picked.kind, "refused", `NODE_ENV=${nodeEnv}`);
  }
  assert.equal(sandboxProvider(resolveConfig({ env }), "test"), null);
  assert.equal(sandboxProviderConfigured(resolveConfig({ env }), "test"), false);
});

test("BOAT_API_KEY with no SANDBOX_PROVIDER picks boat; nothing set is no provider", () => {
  assert.deepEqual(kindOf({ BOAT_API_KEY: "k" }), { kind: "boat" });
  assert.deepEqual(kindOf({ BOAT_API_KEY: "k" }, "production"), { kind: "boat" });
  assert.deepEqual(kindOf({ SANDBOX_PROVIDER: "boat", BOAT_API_KEY: "k" }), { kind: "boat" });
  assert.deepEqual(kindOf({}), { kind: "none" });
  assert.deepEqual(kindOf({ SANDBOX_PROVIDER: "boat" }), { kind: "none" });
  assert.equal(sandboxProvider(resolveConfig({ env: {} }), "development"), null);
});

test("RATEL_CLOUD_API_KEY with no SANDBOX_PROVIDER and no BOAT_API_KEY picks ratel", () => {
  assert.deepEqual(kindOf({ RATEL_CLOUD_API_KEY: "rk" }), { kind: "ratel" });
  assert.deepEqual(kindOf({ RATEL_CLOUD_API_KEY: "rk" }, "production"), { kind: "ratel" });
  const config = resolveConfig({ env: { RATEL_CLOUD_API_KEY: "rk" } });
  assert.ok(sandboxProvider(config, "production"));
  assert.equal(sandboxProviderConfigured(config, "production"), true);
});

test("BOAT_API_KEY wins over RATEL_CLOUD_API_KEY when SANDBOX_PROVIDER is not set", () => {
  assert.deepEqual(kindOf({ BOAT_API_KEY: "k", RATEL_CLOUD_API_KEY: "rk" }), { kind: "boat" });
});

test("an explicit SANDBOX_PROVIDER wins over the keys", () => {
  const both = { BOAT_API_KEY: "k", RATEL_CLOUD_API_KEY: "rk" };
  assert.deepEqual(kindOf({ ...both, SANDBOX_PROVIDER: "ratel" }), { kind: "ratel" });
  assert.deepEqual(kindOf({ ...both, SANDBOX_PROVIDER: "boat" }), { kind: "boat" });
  assert.deepEqual(kindOf({ RATEL_CLOUD_API_KEY: "rk", SANDBOX_PROVIDER: "boat" }), {
    kind: "none",
  });
  assert.deepEqual(kindOf({ BOAT_API_KEY: "k", SANDBOX_PROVIDER: "ratel" }), { kind: "none" });
  assert.deepEqual(kindOf({ ...both, SANDBOX_PROVIDER: "local-docker" }), {
    kind: "local-docker",
  });
});

test("ratel is refused in the Cloud composition: Cloud never calls itself", () => {
  const cloud = { RATEL_COMPOSITION: "cloud", RATEL_CLOUD_API_KEY: "rk" };
  const explicit = kindOf({ ...cloud, SANDBOX_PROVIDER: "ratel" });
  assert.equal(explicit.kind, "refused");
  assert.match(explicit.kind === "refused" ? explicit.reason : "", /Ratel Cloud/);
  assert.equal(kindOf(cloud).kind, "refused");
  assert.equal(sandboxProvider(resolveConfig({ env: cloud }), "production"), null);
  assert.equal(sandboxProviderConfigured(resolveConfig({ env: cloud }), "production"), false);
  // Boat still runs in Cloud, also with a Ratel Cloud key set.
  assert.deepEqual(kindOf({ ...cloud, BOAT_API_KEY: "k" }), { kind: "boat" });
});

test("RATEL_CLOUD_URL is https://app.ratel.sh by default, and must be https outside localhost", () => {
  assert.equal(resolveConfig({ env: {} }).ratelCloud.url, "https://app.ratel.sh");
  const local = resolveConfig({ env: { RATEL_CLOUD_URL: "http://localhost:3001" } });
  assert.equal(local.ratelCloud.url, "http://localhost:3001");
  assert.throws(
    () => resolveConfig({ env: { RATEL_CLOUD_URL: "http://cloud.example.com" } }),
    /RATEL_CLOUD_URL/,
  );
});

test("a SANDBOX_PROVIDER that is not known is refused by the config", () => {
  assert.throws(() => kindOf({ SANDBOX_PROVIDER: "kubernetes" }), /SANDBOX_PROVIDER/);
});

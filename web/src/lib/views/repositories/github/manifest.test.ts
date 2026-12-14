import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGitHubAppManifest, convertManifestCode, manifestFormAction } from "./manifest";

const PEM = "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n";

test("the manifest asks for the permissions and events Ratel uses", () => {
  const manifest = buildGitHubAppManifest("https://ratel.example.com/");
  assert.deepEqual(manifest.default_permissions, {
    metadata: "read",
    contents: "write",
    pull_requests: "write",
    workflows: "write",
    secrets: "write",
    deployments: "read",
    actions: "read",
    checks: "read",
  });
  assert.deepEqual([...manifest.default_events].sort(), [
    "check_suite",
    "deployment",
    "deployment_status",
    "pull_request",
    "pull_request_review",
    "push",
    "release",
    "repository",
    "workflow_run",
  ]);
  assert.equal(manifest.public, false);
  assert.equal(manifest.request_oauth_on_install, true);
  // GitHub's Configure of an installation that exists comes back too, so it can be connected.
  assert.equal(manifest.setup_on_update, true);
});

test("the manifest points GitHub at this install's webhook, setup and callback", () => {
  const manifest = buildGitHubAppManifest("https://ratel.example.com/");
  assert.deepEqual(manifest.hook_attributes, {
    url: "https://ratel.example.com/api/v1/github/webhook",
    active: true,
  });
  assert.equal(manifest.setup_url, "https://ratel.example.com/api/github/setup");
  assert.deepEqual(manifest.callback_urls, ["https://ratel.example.com/api/github/setup"]);
  assert.equal(manifest.redirect_url, "https://ratel.example.com/api/github/app-manifest");
  assert.equal(manifest.url, "https://ratel.example.com");
  assert.equal(manifest.name, "Ratel ratel.example.com");
});

test("a local install gets the webhook off, and a long host a name GitHub accepts", () => {
  assert.equal(buildGitHubAppManifest("http://localhost:3000").hook_attributes.active, false);
  assert.equal(buildGitHubAppManifest("http://127.0.0.1:3000").hook_attributes.active, false);
  const long = buildGitHubAppManifest("https://a-very-long-subdomain.of.example.com");
  assert.ok(long.name.length <= 34);
});

test("the form posts to the person's account, or to an organization", () => {
  assert.equal(manifestFormAction("s.t"), "https://github.com/settings/apps/new?state=s.t");
  assert.equal(
    manifestFormAction("s.t", " acme-inc "),
    "https://github.com/organizations/acme-inc/settings/apps/new?state=s.t",
  );
  assert.equal(manifestFormAction("s.t", "acme/../x"), null);
  assert.equal(manifestFormAction("s.t", "-acme"), null);
});

function reply(status: number, body: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

const CONVERSION = {
  id: 123,
  slug: "ratel-acme",
  client_id: "Iv1.abc",
  client_secret: "client-secret",
  webhook_secret: "hook-secret",
  pem: PEM,
  html_url: "https://github.com/apps/ratel-acme",
  owner: { login: "acme" },
  node_id: "ignored",
};

test("a code is traded for the App's credentials", async () => {
  let called = "";
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    called = `${init?.method} ${String(url)}`;
    return new Response(JSON.stringify(CONVERSION), { status: 201 });
  }) as typeof fetch;
  const result = await convertManifestCode("abc123", fetchFn);
  assert.equal(called, "POST https://api.github.com/app-manifests/abc123/conversions");
  assert.deepEqual(result, {
    ok: true,
    app: {
      appId: "123",
      slug: "ratel-acme",
      clientId: "Iv1.abc",
      clientSecret: "client-secret",
      webhookSecret: "hook-secret",
      privateKey: PEM,
      htmlUrl: "https://github.com/apps/ratel-acme",
      owner: "acme",
    },
  });
});

test("a bad code never reaches GitHub, and a refusal or a bad body is not an App", async () => {
  const never = (async () => {
    throw new Error("must not be called");
  }) as typeof fetch;
  assert.deepEqual(await convertManifestCode("../x", never), { ok: false, reason: "bad_code" });
  assert.deepEqual(await convertManifestCode(null, never), { ok: false, reason: "bad_code" });
  assert.deepEqual(await convertManifestCode("abc", reply(404, {})), {
    ok: false,
    reason: "refused",
  });
  assert.deepEqual(await convertManifestCode("abc", never), { ok: false, reason: "refused" });
  assert.deepEqual(await convertManifestCode("abc", reply(201, { ...CONVERSION, pem: "x" })), {
    ok: false,
    reason: "bad_response",
  });
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { CLOUD_REMOTE_ENDPOINTS } from "@/lib/contracts/cloud-remote/endpoints";
import { generateApiKey, PUBLISHABLE_KEY_PREFIX } from "@/lib/platform/api-keys";
import {
  ALL_SCOPES,
  API_KEY_SCOPE_INFO,
  API_KEY_SCOPES,
  type ApiKeyScope,
  apiKeyAccess,
  hasScope,
  INGEST_SCOPES,
  isApiKeyScope,
  isPublishableScopes,
  missingScopeMessage,
  presetScopes,
  READ_ONLY_SCOPES,
  resolveScopeChoice,
  SCOPE_GROUPS,
} from "@/lib/platform/api-keys/scopes";

test("a Full key ('*') holds every scope, including ones added later", () => {
  for (const scope of API_KEY_SCOPES) assert.ok(hasScope([ALL_SCOPES], scope), scope);
});

test("a narrow key holds only what it lists, and unknown stored values grant nothing", () => {
  assert.ok(hasScope(["catalog:read"], "catalog:read"));
  assert.ok(!hasScope(["catalog:read"], "catalog:write"));
  assert.ok(!hasScope(["catalog:*"], "catalog:read"));
  assert.ok(!hasScope([], "ingest:traces"));
});

test("the ingest preset is the three ingest scopes and nothing that reads or changes anything", () => {
  assert.deepEqual([...presetScopes("ingest")], ["ingest:traces", "ingest:logs", "ingest:events"]);
  for (const scope of API_KEY_SCOPES) {
    assert.equal(
      hasScope(presetScopes("ingest") as string[], scope),
      scope.startsWith("ingest:"),
      scope,
    );
  }
});

test("read-only reads but never writes, spends credit, or reads captured content", () => {
  for (const scope of READ_ONLY_SCOPES) assert.match(scope, /:read$/);
  for (const forbidden of ["content:read", "embeddings", "tool_picker", "mcp:write"] as const) {
    assert.ok(!READ_ONLY_SCOPES.includes(forbidden), forbidden);
  }
});

test("only a key whose every scope is an ingest scope is publishable", () => {
  assert.ok(isPublishableScopes([...INGEST_SCOPES]));
  assert.ok(isPublishableScopes(["ingest:logs"]));
  assert.ok(!isPublishableScopes([]));
  assert.ok(!isPublishableScopes([ALL_SCOPES]));
  assert.ok(!isPublishableScopes(["ingest:traces", "catalog:read"]));
});

test("a stored list reads back as its preset, in any order, or as custom", () => {
  assert.equal(apiKeyAccess([ALL_SCOPES]), "full");
  assert.equal(apiKeyAccess(["ingest:events", "ingest:traces", "ingest:logs"]), "ingest");
  assert.equal(apiKeyAccess([...READ_ONLY_SCOPES].reverse()), "read_only");
  assert.equal(apiKeyAccess(["ingest:traces"]), "custom");
});

test("the create form's choice resolves to what is stored, and anything odd is refused", () => {
  assert.deepEqual(resolveScopeChoice({}), { ok: true, scopes: [ALL_SCOPES] });
  assert.deepEqual(resolveScopeChoice({ preset: "ingest" }), {
    ok: true,
    scopes: [...INGEST_SCOPES],
  });
  assert.deepEqual(
    resolveScopeChoice({
      preset: "custom",
      scopes: ["skills:read", "catalog:read", "skills:read"],
    }),
    {
      ok: true,
      scopes: ["catalog:read", "skills:read"],
    },
  );
  assert.equal(resolveScopeChoice({ preset: "custom", scopes: [] }).ok, false);
  assert.equal(resolveScopeChoice({ preset: "custom", scopes: ["*"] }).ok, false);
  assert.equal(resolveScopeChoice({ preset: "custom", scopes: ["catalog:delete"] }).ok, false);
  assert.equal(resolveScopeChoice({ preset: "admin" as never }).ok, false);
});

test("every scope has a label, and the 403 reason names the scope", () => {
  for (const scope of API_KEY_SCOPES) assert.ok(API_KEY_SCOPE_INFO[scope].label, scope);
  assert.match(missingScopeMessage("catalog:read"), /"catalog:read"/);
});

test("a publishable key carries its own prefix, a secret key does not", () => {
  const publishable = generateApiKey("publishable");
  assert.ok(publishable.plaintext.startsWith(PUBLISHABLE_KEY_PREFIX));
  assert.equal(publishable.prefix.length, PUBLISHABLE_KEY_PREFIX.length + 8);
  const secret = generateApiKey();
  assert.ok(secret.plaintext.startsWith("rtl_"));
  assert.ok(!secret.plaintext.startsWith(PUBLISHABLE_KEY_PREFIX));
});

test("each scope that a Ratel Cloud remote endpoint needs is a scope that a key can be given", () => {
  const named = new Set(
    Object.values(CLOUD_REMOTE_ENDPOINTS).flatMap((endpoint) =>
      endpoint.scope ? [endpoint.scope] : [],
    ),
  );
  assert.deepEqual([...named].sort(), ["cloud:builds", "cloud:simulate", "cloud:vms"]);
  for (const scope of named) {
    assert.ok(isApiKeyScope(scope), scope);
    assert.ok(API_KEY_SCOPE_INFO[scope as ApiKeyScope].label, scope);
    const choice = resolveScopeChoice({ preset: "custom", scopes: [scope] });
    assert.deepEqual(choice, { ok: true, scopes: [scope] }, scope);
  }
});

test("the custom picker shows every scope group, so each scope can be ticked", () => {
  for (const scope of API_KEY_SCOPES) {
    assert.ok(SCOPE_GROUPS.includes(API_KEY_SCOPE_INFO[scope].group), scope);
  }
  for (const group of SCOPE_GROUPS) {
    assert.ok(
      API_KEY_SCOPES.some((scope) => API_KEY_SCOPE_INFO[scope].group === group),
      `${group} has no scope`,
    );
  }
});

test("a custom key with only the evals scopes is stored as those two, and reads as custom", () => {
  const choice = resolveScopeChoice({ preset: "custom", scopes: ["evals:write", "evals:read"] });
  assert.deepEqual(choice, { ok: true, scopes: ["evals:read", "evals:write"] });
  assert.equal(apiKeyAccess(["evals:read", "evals:write"]), "custom");
  assert.equal(isPublishableScopes(["evals:read", "evals:write"]), false);
});

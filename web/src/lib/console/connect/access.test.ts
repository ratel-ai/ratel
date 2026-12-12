import assert from "node:assert/strict";
import { test } from "node:test";
import { apiKeyPolicy } from "@/lib/platform/api-keys/policy";
import { presetScopes } from "@/lib/platform/api-keys/scopes";
import { connectScopes, grantScopes } from "./access";

test("a connect key sends traces; one allowed to push also reads and pushes sandboxes", () => {
  assert.deepEqual(connectScopes({ sandboxes: false }), [...presetScopes("ingest")]);
  assert.deepEqual(connectScopes({ sandboxes: true }), [
    ...presetScopes("ingest"),
    "sandboxes:read",
    "sandboxes:write",
  ]);
});

test("the ingest-only key stays publishable; a push key is a secret one", () => {
  assert.equal(apiKeyPolicy(connectScopes({ sandboxes: false })).publishable, true);
  assert.equal(apiKeyPolicy(connectScopes({ sandboxes: true })).publishable, false);
});

test("a grant without stored scopes (made before them) issues the ingest key", () => {
  assert.deepEqual(grantScopes(null), [...presetScopes("ingest")]);
  assert.deepEqual(grantScopes(["ingest:traces", "sandboxes:read"]), [
    "ingest:traces",
    "sandboxes:read",
  ]);
});

test("a stored scope a connect code can never carry is dropped, so a bad row cannot issue a full key", () => {
  assert.deepEqual(grantScopes(["*", "projects:write", "sandboxes:write"]), ["sandboxes:write"]);
  assert.deepEqual(grantScopes(["*"]), [...presetScopes("ingest")]);
});

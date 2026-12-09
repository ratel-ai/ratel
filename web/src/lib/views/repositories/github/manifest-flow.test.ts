import assert from "node:assert/strict";
import { test } from "node:test";
import { signSetupState } from "../setup-state";
import type { CreatedGitHubApp } from "./manifest";
import { completeManifest, type ManifestCallbackDeps, signManifestState } from "./manifest-flow";

const KEY = "k".repeat(40);
const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-07T10:00:00Z");
const APP: CreatedGitHubApp = {
  appId: "1",
  slug: "ratel",
  clientId: "Iv1",
  clientSecret: "cs",
  webhookSecret: "ws",
  privateKey: "pem",
  htmlUrl: "https://github.com/apps/ratel",
  owner: "acme",
};

function deps(over: Partial<ManifestCallbackDeps> = {}) {
  const saved: Array<{ app: CreatedGitHubApp; userId: string }> = [];
  const converted: string[] = [];
  const value: ManifestCallbackDeps = {
    secretKey: KEY,
    isAdmin: async () => true,
    convert: async (code) => {
      converted.push(code);
      return { ok: true, app: APP };
    },
    save: async (app, userId) => {
      saved.push({ app, userId });
    },
    now: NOW,
    ...over,
  };
  return { value, saved, converted };
}

const state = () => signManifestState({ projectId: PROJECT, userId: "u1" }, KEY, NOW);

test("the admin who started the flow gets the App stored", async () => {
  const d = deps();
  const result = await completeManifest(
    { state: state(), code: "abc", sessionUserId: "u1" },
    d.value,
  );
  assert.deepEqual(result, { ok: true, projectId: PROJECT, app: APP });
  assert.deepEqual(d.converted, ["abc"]);
  assert.deepEqual(d.saved, [{ app: APP, userId: "u1" }]);
});

test("a refused callback never trades the code", async () => {
  const cases: Array<
    [Parameters<typeof completeManifest>[0], Partial<ManifestCallbackDeps>, string]
  > = [
    [{ state: state(), code: "abc", sessionUserId: "u1" }, { secretKey: undefined }, "no_key"],
    [{ state: "x.y", code: "abc", sessionUserId: "u1" }, {}, "bad_state"],
    [{ state: state(), code: "abc", sessionUserId: null }, {}, "signed_out"],
    [{ state: state(), code: "abc", sessionUserId: "u2" }, {}, "other_user"],
    [
      { state: state(), code: "abc", sessionUserId: "u1" },
      { isAdmin: async () => false },
      "not_admin",
    ],
    // Ten minutes later the state has expired.
    [{ state: state(), code: "abc", sessionUserId: "u1" }, { now: NOW + 11 * 60_000 }, "bad_state"],
    // An install link's state (signed with the App's client secret) is not a manifest state.
    [
      {
        state: signSetupState({ projectId: PROJECT, userId: "u1" }, KEY, NOW),
        code: "abc",
        sessionUserId: "u1",
      },
      {},
      "bad_state",
    ],
  ];
  for (const [input, over, reason] of cases) {
    const d = deps(over);
    const result = await completeManifest(input, d.value);
    assert.equal(result.ok ? "ok" : result.reason, reason);
    assert.deepEqual(d.converted, []);
    assert.deepEqual(d.saved, []);
  }
});

test("GitHub's refusal stores nothing", async () => {
  const d = deps({ convert: async () => ({ ok: false, reason: "refused" }) });
  const result = await completeManifest(
    { state: state(), code: "abc", sessionUserId: "u1" },
    d.value,
  );
  assert.deepEqual(result, { ok: false, status: 502, reason: "github" });
  assert.deepEqual(d.saved, []);
});

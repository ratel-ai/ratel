import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGitHubApp } from "./github/fake";
import { completeSetup, type SetupDeps } from "./setup";
import { SETUP_STATE_TTL_MS, signSetupState, verifySetupState } from "./setup-state";

const SECRET = "client-secret-for-tests";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-11-30T10:00:00Z");

function setup(over: Partial<SetupDeps> = {}) {
  const app = new FakeGitHubApp();
  app.userCodes.set("code-ana", [{ id: 77, account: "acme", repositoryIds: [4242] }]);
  const grants: Array<Parameters<SetupDeps["grantInstallation"]>[0]> = [];
  const deps: SetupDeps = {
    secret: SECRET,
    app,
    organizationOf: async (userId, projectId) =>
      userId === "user_ana" && projectId === PROJECT ? ORG : null,
    grantInstallation: async (input) => {
      grants.push(input);
    },
    offerInstallations: async () => "offer-1",
    now: () => NOW,
    ...over,
  };
  return { deps, grants };
}

const state = (userId = "user_ana", at = NOW, secret = SECRET) =>
  signSetupState({ projectId: PROJECT, userId }, secret, at);
const call = (over: Record<string, string | null> = {}) => ({
  state: state(),
  code: "code-ana",
  installationId: "77",
  sessionUserId: "user_ana",
  ...over,
});

test("a member who installed the App grants the installation to the project's organization", async () => {
  const { deps, grants } = setup();
  const result = await completeSetup(call(), deps);
  assert.deepEqual(result, {
    ok: true,
    kind: "granted",
    projectId: PROJECT,
    installationId: 77,
    account: "acme",
    returnTo: null,
  });
  assert.deepEqual(grants, [
    {
      organizationId: ORG,
      installationId: 77,
      account: "acme",
      repositoryIds: [4242],
      grantedBy: "user_ana",
    },
  ]);
});

test("a bad, forged or expired state is refused, and nothing is granted", async () => {
  const { deps, grants } = setup();
  const [body] = state().split(".");
  const forged = `${Buffer.from(JSON.stringify({ p: PROJECT, u: "user_ana", e: NOW + 1e6 })).toString("base64url")}.${state().split(".")[1]}`;
  const expired = state("user_ana", NOW - SETUP_STATE_TTL_MS - 1);
  for (const bad of [
    null,
    "",
    "nonsense",
    `${body}.`,
    forged,
    state("user_ana", NOW, "other"),
    expired,
  ]) {
    assert.deepEqual(await completeSetup(call({ state: bad }), deps), {
      ok: false,
      reason: "bad_state",
      status: 400,
    });
  }
  assert.equal(grants.length, 0);
});

test("the state is valid for 10 minutes", () => {
  const signed = state();
  assert.ok(verifySetupState(signed, SECRET, NOW + SETUP_STATE_TTL_MS - 1));
  assert.equal(verifySetupState(signed, SECRET, NOW + SETUP_STATE_TTL_MS), null);
});

test("a person who is not a member, or not the one who started, is refused", async () => {
  const { deps, grants } = setup();
  const notMember = await completeSetup(
    call({ state: state("user_bob"), sessionUserId: "user_bob" }),
    deps,
  );
  assert.deepEqual(notMember, { ok: false, reason: "not_member", status: 403 });
  const other = await completeSetup(call({ sessionUserId: "user_bob" }), deps);
  assert.deepEqual(other, { ok: false, reason: "other_user", status: 403 });
  const signedOut = await completeSetup(call({ sessionUserId: null }), deps);
  assert.deepEqual(signedOut, { ok: false, reason: "not_signed_in", status: 401 });
  assert.equal(grants.length, 0);
});

test("an installation GitHub does not report for the person is refused", async () => {
  const { deps, grants } = setup();
  const someoneElses = await completeSetup(call({ installationId: "99" }), deps);
  assert.deepEqual(someoneElses, { ok: false, reason: "not_your_installation", status: 403 });
  const badCode = await completeSetup(call({ code: "stolen" }), deps);
  assert.deepEqual(badCode, { ok: false, reason: "not_your_installation", status: 403 });
  const badId = await completeSetup(call({ installationId: "77abc" }), deps);
  assert.deepEqual(badId, { ok: false, reason: "bad_request", status: 400 });
  const nothing = await completeSetup(call({ code: null, installationId: null }), deps);
  assert.deepEqual(nothing, { ok: false, reason: "bad_request", status: 400 });
  assert.equal(grants.length, 0);
});

test("without the OAuth client or the App, setup does not exist", async () => {
  const noSecret = setup({ secret: undefined });
  assert.equal((await completeSetup(call(), noSecret.deps)).ok, false);
  const noApp = setup({ app: null });
  assert.deepEqual(await completeSetup(call(), noApp.deps), {
    ok: false,
    reason: "not_configured",
    status: 404,
  });
});

test("GitHub's own Configure, with no state of Ratel, connects nothing and is not an error", async () => {
  const { deps, grants } = setup();
  const updated = await completeSetup(call({ state: null, setupAction: "update" }), deps);
  assert.deepEqual(updated, { ok: true, kind: "updated" });
  // An install with no state stays a bad link.
  const install = await completeSetup(call({ state: null, setupAction: "install" }), deps);
  assert.deepEqual(install, { ok: false, reason: "bad_state", status: 400 });
  assert.equal(grants.length, 0);
});

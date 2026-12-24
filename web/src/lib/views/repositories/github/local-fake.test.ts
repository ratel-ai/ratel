import assert from "node:assert/strict";
import { test } from "node:test";
import { verifySetupState } from "../setup-state";
import {
  LOCAL_FAKE_GITHUB,
  localFakeGitHubApp,
  localFakeGitHubOn,
  localFakeInstallLink,
} from "./local-fake";

test("the fake GitHub is on only with GITHUB_APP_FAKE=1 outside production", () => {
  assert.equal(localFakeGitHubOn({ GITHUB_APP_FAKE: "1", NODE_ENV: "development" }), true);
  assert.equal(localFakeGitHubOn({ GITHUB_APP_FAKE: "1" }), true);
  assert.equal(localFakeGitHubOn({ GITHUB_APP_FAKE: "1", NODE_ENV: "production" }), false);
  assert.equal(localFakeGitHubOn({ GITHUB_APP_FAKE: "true", NODE_ENV: "development" }), false);
  assert.equal(localFakeGitHubOn({ NODE_ENV: "development" }), false);
});

test("the install link goes straight to the local setup route, with the fake's code and a signed state", () => {
  const link = new URL(
    localFakeInstallLink({ projectId: "p1", userId: "u1", returnTo: "/project/p1/x" }),
    "http://localhost",
  );
  assert.equal(link.pathname, "/api/github/setup");
  assert.equal(link.searchParams.get("installation_id"), String(LOCAL_FAKE_GITHUB.installationId));
  assert.equal(link.searchParams.get("code"), LOCAL_FAKE_GITHUB.code);
  const state = verifySetupState(link.searchParams.get("state") ?? "", LOCAL_FAKE_GITHUB.secret);
  assert.equal(state?.projectId, "p1");
  assert.equal(state?.userId, "u1");
});

test("the fake GitHub holds the demo repository and reports it for the fake's code", async () => {
  const app = localFakeGitHubApp();
  const [installation] = await app.userInstallations(LOCAL_FAKE_GITHUB.code);
  assert.equal(installation?.id, LOCAL_FAKE_GITHUB.installationId);
  assert.equal(installation?.account, "ratel-demo");
  const [repository] = await app.listInstallationRepositories(LOCAL_FAKE_GITHUB.installationId);
  assert.equal(repository?.fullName, "ratel-demo/support-agents");
  assert.equal(repository?.ownerType, "Organization");
  const ref = { installationId: LOCAL_FAKE_GITHUB.installationId, fullName: repository.fullName };
  const head = await app.branchHead(ref, "main");
  assert.match((await app.readFile(ref, head, "agents/support-python/ratel.yaml")) ?? "", /name:/);
});

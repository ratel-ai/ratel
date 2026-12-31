import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGitHubApp } from "./github/fake";
import { safeReturnTo, setupLanding } from "./return-to";
import { completeSetup } from "./setup";
import { signSetupState } from "./setup-state";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

test("returnTo accepts the Overview, the repositories settings page and the sandbox wizard of the same project", () => {
  for (const path of [
    `/project/${PROJECT}`,
    `/project/${PROJECT}/settings/repositories`,
    `/project/${PROJECT}/settings/repositories?tab=builds`,
    `/project/${PROJECT}/sandbox-builds/new`,
    `/project/${PROJECT}/sandbox-builds/new/repository`,
    `/project/${PROJECT}/sandbox-builds/new/connect`,
    `/project/${PROJECT}/sandbox-builds/new/repository?step=2`,
  ]) {
    assert.equal(safeReturnTo(PROJECT, path), path, path);
  }
});

test("returnTo accepts the onboarding flow of the same project, at one of its steps", () => {
  for (const path of [`/onboarding/${PROJECT}`, `/onboarding/${PROJECT}?step=github`]) {
    assert.equal(safeReturnTo(PROJECT, path), path, path);
  }
  for (const path of [
    `/onboarding/${OTHER}?step=github`,
    `/onboarding/${PROJECT}?step=https://evil.example`,
    `/onboarding/${PROJECT}?next=/x`,
    `/onboarding/${PROJECT}/x`,
    `/onboarding/${PROJECT}?step=github#x`,
    `/onboarding?project=${PROJECT}`,
    "/onboarding",
  ]) {
    assert.equal(safeReturnTo(PROJECT, path), null, path);
  }
  assert.equal(
    setupLanding(PROJECT, 77, `/onboarding/${PROJECT}?step=github`),
    `/onboarding/${PROJECT}?step=github&installed=77`,
  );
});

test("returnTo refuses an absolute URL, another project, a path with // or a backslash, and other pages", () => {
  for (const path of [
    "https://evil.example/project/x",
    `//evil.example/project/${PROJECT}/sandbox-builds/new`,
    `/project/${PROJECT}//sandbox-builds/new`,
    `/project/${PROJECT}/sandbox-builds/new//evil.example`,
    `/project/${PROJECT}/sandbox-builds/new\\evil`,
    `/\\evil.example`,
    `/project/${OTHER}`,
    `/project/${PROJECT}?next=/x`,
    `/project/${OTHER}/sandbox-builds/new`,
    `/project/${OTHER}/settings/repositories`,
    `/project/${PROJECT}/sandbox-builds/new/../../settings/api-keys`,
    `/project/${PROJECT}/sandbox-builds/new/%2e%2e/x`,
    `/project/${PROJECT}/sandbox-builds/newer`,
    `/project/${PROJECT}/settings/repositories/x`,
    `/project/${PROJECT}/settings`,
    `/project/${PROJECT}/sandbox-builds/new#x`,
    `/project/${PROJECT}/sandbox-builds/new?next=https://evil.example`,
    "javascript:alert(1)",
    "",
    "relative/path",
  ]) {
    assert.equal(safeReturnTo(PROJECT, path), null, path);
  }
  assert.equal(safeReturnTo(PROJECT, undefined), null);
  assert.equal(safeReturnTo(PROJECT, 42), null);
});

test("the landing after the setup is the returnTo with the installation, else the settings page", () => {
  assert.equal(
    setupLanding(PROJECT, 77, `/project/${PROJECT}/sandbox-builds/new/repository`),
    `/project/${PROJECT}/sandbox-builds/new/repository?installed=77`,
  );
  assert.equal(
    setupLanding(PROJECT, 77, `/project/${PROJECT}/settings/repositories?tab=a`),
    `/project/${PROJECT}/settings/repositories?tab=a&installed=77`,
  );
  assert.equal(
    setupLanding(PROJECT, 77, "https://evil.example"),
    `/project/${PROJECT}/settings/repositories?installed=77`,
  );
  assert.equal(
    setupLanding(PROJECT, 77, null),
    `/project/${PROJECT}/settings/repositories?installed=77`,
  );
});

test("the signed state carries returnTo to the setup, and a returnTo of another project is dropped", async () => {
  const SECRET = "client-secret-for-tests";
  const NOW = Date.parse("2026-11-30T10:00:00Z");
  const app = new FakeGitHubApp();
  app.userCodes.set("code-ana", [{ id: 77, account: "acme", repositoryIds: [4242] }]);
  const deps = {
    secret: SECRET,
    app,
    organizationOf: async () => "22222222-2222-4222-8222-222222222222",
    grantInstallation: async () => {},
    offerInstallations: async () => "offer-1",
    now: () => NOW,
  };
  const run = (returnTo?: string) =>
    completeSetup(
      {
        state: signSetupState({ projectId: PROJECT, userId: "user_ana", returnTo }, SECRET, NOW),
        code: "code-ana",
        installationId: "77",
        sessionUserId: "user_ana",
      },
      deps,
    );
  const wizard = `/project/${PROJECT}/sandbox-builds/new/repository`;
  assert.deepEqual(await run(wizard), {
    ok: true,
    kind: "granted",
    projectId: PROJECT,
    installationId: 77,
    account: "acme",
    returnTo: wizard,
  });
  const other = await run(`/project/${OTHER}/sandbox-builds/new`);
  assert.ok(other.ok && other.kind === "granted" && other.returnTo === null);
  const none = await run();
  assert.ok(none.ok && none.kind === "granted" && none.returnTo === null);
});

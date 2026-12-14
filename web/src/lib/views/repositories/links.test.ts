import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGitHubApp } from "./github/fake";
import { type LinkDeps, listProjectRepositories } from "./links";
import type { OrganizationGithubInstallationRow } from "./schema";

const PROJECT = "00000000-0000-4000-8000-000000000001";
const ORG = "00000000-0000-4000-8000-000000000002";

function grant(installationId: number, account: string): OrganizationGithubInstallationRow {
  return {
    organizationId: ORG,
    installationId,
    account,
    repositoryIds: [installationId * 10],
  } as OrganizationGithubInstallationRow;
}

function deps(app: FakeGitHubApp, grants: OrganizationGithubInstallationRow[]): LinkDeps {
  return {
    app,
    installations: async () => grants,
    links: async () => [],
    link: async () => true,
    unlink: async () => false,
  };
}

test("each installation carries the type of the account it is installed on", async () => {
  const app = new FakeGitHubApp()
    .addRepository(1, {
      id: 10,
      fullName: "beluga-labs/beluga",
      defaultBranch: "main",
      private: true,
      ownerType: "Organization",
      commits: {},
    })
    .addRepository(2, {
      id: 20,
      fullName: "ana/agent",
      defaultBranch: "main",
      private: false,
      ownerType: "User",
      commits: {},
    })
    .addRepository(3, {
      id: 30,
      fullName: "old/agent",
      defaultBranch: "main",
      private: false,
      commits: {},
    });

  const listed = await listProjectRepositories(
    PROJECT,
    deps(app, [grant(1, "beluga-labs"), grant(2, "ana"), grant(3, "old"), grant(4, "gone")]),
  );

  assert.deepEqual(
    listed.installations.map(({ installationId, accountType, reachable }) => ({
      installationId,
      accountType,
      reachable,
    })),
    [
      { installationId: 1, accountType: "Organization", reachable: true },
      { installationId: 2, accountType: "User", reachable: true },
      { installationId: 3, accountType: null, reachable: true },
      { installationId: 4, accountType: null, reachable: false },
    ],
  );
});

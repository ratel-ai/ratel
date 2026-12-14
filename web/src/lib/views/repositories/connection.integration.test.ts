import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite, MIGRATIONS_DIR } from "@/lib/platform/db/test-support";
import {
  type ConnectionDeps,
  connectOfferedInstallation,
  disconnectInstallation,
  offeredInstallations,
} from "./connection";
import { FakeGitHubApp } from "./github/fake";
import { type LinkDeps, linkProjectRepository, listProjectRepositories } from "./links";
import * as repositories from "./schema";
import { completeSetup, type SetupDeps } from "./setup";
import { setupLink } from "./setup/store";
import { signSetupState, verifySetupState } from "./setup-state";
import * as store from "./store";

/**
 * The GitHub connection of a Ratel organization: an installation connected once (from any of its
 * projects) is available to each project of the organization, and each project links its own
 * repositories from it. Runs the setup callback, the links and the store on one database.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG = "44444444-4444-4444-8444-444444444444";
const PROD = "11111111-1111-4111-8111-111111111111";
const STAGING = "33333333-3333-4333-8333-333333333333";
const STRANGER = "55555555-5555-4555-8555-555555555555";
const SECRET = "client-secret-for-tests";
const NOW = Date.parse("2026-12-14T10:00:00Z");

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

const app = new FakeGitHubApp()
  .addRepository(77, repo(4242, "acme/support-agent"))
  .addRepository(77, repo(5151, "acme/tools"))
  .addRepository(88, repo(6262, "ana/side-project"));
// Ana reaches both installations: acme (already installed) and her own account.
app.userCodes.set("code-ana", [
  { id: 77, account: "acme", repositoryIds: [4242, 5151] },
  { id: 88, account: "ana", repositoryIds: [6262] },
]);
// Eve is in another Ratel organization and has no access to acme on GitHub.
app.userCodes.set("code-eve", [{ id: 99, account: "eve", repositoryIds: [] }]);

/** Who is a member of which project's organization. */
const MEMBERS: Record<string, Record<string, string>> = {
  user_ana: { [PROD]: ORG, [STAGING]: ORG },
  user_eve: { [STRANGER]: OTHER_ORG },
};

const setupDeps = (): SetupDeps => ({
  secret: SECRET,
  app,
  organizationOf: async (userId, projectId) => MEMBERS[userId]?.[projectId] ?? null,
  grantInstallation: (input) => store.grantOrganizationInstallation(input, db),
  offerInstallations: (input) => store.saveInstallationOffer(input, db, new Date(NOW)),
  now: () => NOW,
});

const connectionDeps = (): ConnectionDeps => ({
  organizationOf: async (userId, projectId) => MEMBERS[userId]?.[projectId] ?? null,
  findOffer: (offerId, userId) => store.findInstallationOffer(offerId, userId, new Date(NOW), db),
  grantInstallation: (input) => store.grantOrganizationInstallation(input, db),
  organizationInstallations: (organizationId) =>
    store.organizationInstallations(organizationId, db),
  disconnect: (organizationId, installationId) =>
    store.disconnectOrganizationInstallation(organizationId, installationId, db),
});

const linkDeps = (): LinkDeps => ({
  app,
  installations: (projectId) => store.projectInstallations(projectId, db),
  links: (projectId) => store.listRepositoryLinks(projectId, db),
  link: (input) => store.linkGrantedRepository(input, db),
  unlink: (projectId, repositoryId) => store.unlinkRepository(projectId, repositoryId, db),
});

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: { ...platform, ...repositories } }) as unknown as ReturnType<
    typeof getDb
  >;
});
beforeEach(async () => {
  await client.exec(`
    delete from project_repositories; delete from project_github_installations;
    delete from organization_github_installations; delete from github_installation_offers;
    delete from projects;
    insert into projects (id, organization_id, name, slug) values
      ('${PROD}', '${ORG}', 'ratel-app-prod', 'prod'),
      ('${STAGING}', '${ORG}', 'ratel-app-staging', 'staging'),
      ('${STRANGER}', '${OTHER_ORG}', 'Stranger', 'stranger');
  `);
});
after(async () => {
  await client.close();
});

const callback = (
  query: { code?: string | null; installationId?: string | null; state?: string | null },
  over: { projectId?: string; userId?: string } = {},
) => {
  const projectId = over.projectId ?? PROD;
  const userId = over.userId ?? "user_ana";
  return completeSetup(
    {
      state:
        query.state === undefined
          ? signSetupState({ projectId, userId }, SECRET, NOW)
          : query.state,
      code: query.code === undefined ? "code-ana" : query.code,
      installationId: query.installationId === undefined ? "77" : query.installationId,
      sessionUserId: userId,
    },
    setupDeps(),
  );
};

test("an installation connected from one project is available to each project of the organization", async () => {
  const granted = await callback({});
  assert.equal(granted.ok && granted.kind, "granted");

  const staging = await listProjectRepositories(STAGING, linkDeps());
  assert.deepEqual(
    staging.installations.map(({ installationId, account }) => ({ installationId, account })),
    [{ installationId: 77, account: "acme" }],
  );
  assert.deepEqual(
    staging.available.map((repository) => repository.fullName),
    ["acme/support-agent", "acme/tools"],
  );
  // Each project links its own repositories.
  const linked = await linkProjectRepository(
    { projectId: STAGING, repositoryId: 4242, linkedBy: "user_ana" },
    linkDeps(),
  );
  assert.equal(linked.ok, true);
  assert.deepEqual((await store.listRepositoryLinks(PROD, db)).length, 0);
  // Another organization sees nothing.
  const stranger = await listProjectRepositories(STRANGER, linkDeps());
  assert.deepEqual(stranger.installations, []);
  assert.deepEqual(stranger.available, []);
});

test("GitHub's Configure of an installation that exists (setup_action=update) completes the connection", async () => {
  // GitHub sends the same query as an install, with setup_action=update: the code proves access.
  const result = await callback({ installationId: "77" }, { projectId: STAGING });
  assert.deepEqual(result, {
    ok: true,
    kind: "granted",
    projectId: STAGING,
    installationId: 77,
    account: "acme",
    returnTo: null,
  });
  assert.deepEqual(
    (await store.organizationInstallations(ORG, db)).map((row) => row.installationId),
    [77],
  );
});

test("another organization cannot claim an installation its member cannot access on GitHub", async () => {
  await callback({});
  const claimed = await callback(
    { code: "code-eve", installationId: "77" },
    { projectId: STRANGER, userId: "user_eve" },
  );
  assert.deepEqual(claimed, { ok: false, reason: "not_your_installation", status: 403 });
  assert.deepEqual(await store.organizationInstallations(OTHER_ORG, db), []);
  // A member of the organization cannot name a project of another organization either.
  const crossed = await callback({}, { projectId: STRANGER });
  assert.deepEqual(crossed, { ok: false, reason: "not_member", status: 403 });
});

test("a return without a code goes through GitHub's authorization, and keeps the installation", async () => {
  const result = await callback({ code: null, installationId: "77" });
  assert.equal(result.ok && result.kind, "authorize");
  const state = result.ok && result.kind === "authorize" ? result.state : "";
  const verified = verifySetupState(state, SECRET, NOW);
  assert.equal(verified?.projectId, PROD);
  assert.equal(verified?.installationId, 77);
  assert.equal(await store.organizationInstallations(ORG, db).then((rows) => rows.length), 0);

  // Back from the authorization, with a code and no installation_id: the state names it.
  const granted = await callback({ state, installationId: null });
  assert.equal(granted.ok && granted.kind, "granted");
  assert.equal(granted.ok && granted.kind === "granted" && granted.installationId, 77);
});

test("the in-app path lists the person's installations, and connects the one they pick", async () => {
  const result = await callback({ installationId: null });
  assert.equal(result.ok && result.kind, "choose");
  const offerId = result.ok && result.kind === "choose" ? result.offerId : "";
  assert.deepEqual(await store.organizationInstallations(ORG, db), []);

  const offered = await offeredInstallations(
    { offerId, userId: "user_ana", projectId: PROD },
    connectionDeps(),
  );
  assert.deepEqual(offered, [
    { installationId: 77, account: "acme", connected: false },
    { installationId: 88, account: "ana", connected: false },
  ]);

  const connected = await connectOfferedInstallation(
    { offerId, installationId: 77, userId: "user_ana", projectId: PROD },
    connectionDeps(),
  );
  assert.deepEqual(connected, { ok: true, installationId: 77, account: "acme" });
  const [row] = await store.organizationInstallations(ORG, db);
  assert.deepEqual(row?.repositoryIds, [4242, 5151]);
  assert.deepEqual(row?.pushRepositoryIds, [4242, 5151]);
  assert.deepEqual(
    (
      await offeredInstallations({ offerId, userId: "user_ana", projectId: PROD }, connectionDeps())
    )?.map((one) => one.connected),
    [true, false],
  );
});

test("an offer is only for the person who signed in, in that organization, and not after it expires", async () => {
  const result = await callback({ installationId: null });
  const offerId = result.ok && result.kind === "choose" ? result.offerId : "";
  const pick = (over: Partial<Parameters<typeof connectOfferedInstallation>[0]>) =>
    connectOfferedInstallation(
      { offerId, installationId: 77, userId: "user_ana", projectId: PROD, ...over },
      connectionDeps(),
    );
  assert.deepEqual(await pick({ userId: "user_eve", projectId: STRANGER }), {
    ok: false,
    reason: "no_offer",
  });
  assert.deepEqual(await pick({ projectId: STRANGER }), { ok: false, reason: "not_member" });
  assert.deepEqual(await pick({ installationId: 99 }), { ok: false, reason: "not_offered" });
  assert.deepEqual(await pick({ offerId: "not-a-uuid" }), { ok: false, reason: "no_offer" });
  const expired = await store.findInstallationOffer(
    offerId,
    "user_ana",
    new Date(NOW + 11 * 60_000),
    db,
  );
  assert.equal(expired, null);
  assert.deepEqual(await store.organizationInstallations(ORG, db), []);
});

test("removing a project leaves the organization's installation", async () => {
  await callback({});
  await client.exec(`delete from projects where id = '${PROD}'`);
  assert.deepEqual(
    (await store.organizationInstallations(ORG, db)).map((row) => row.installationId),
    [77],
  );
  assert.equal((await listProjectRepositories(STAGING, linkDeps())).available.length, 2);
});

test("a second connection adds the repositories its person reaches, and never removes any", async () => {
  await store.grantOrganizationInstallation(
    {
      organizationId: ORG,
      installationId: 77,
      account: "acme",
      repositoryIds: [4242],
      grantedBy: "a",
    },
    db,
  );
  await store.grantOrganizationInstallation(
    {
      organizationId: ORG,
      installationId: 77,
      account: "acme",
      repositoryIds: [5151],
      grantedBy: "b",
    },
    db,
  );
  const [row] = await store.organizationInstallations(ORG, db);
  assert.deepEqual(row?.repositoryIds, [4242, 5151]);
  assert.deepEqual(row?.pushRepositoryIds, [4242, 5151]);
  assert.equal(row?.grantedBy, "b");
});

test("the setup writes to a repository only while the organization's grant holds it with push access", async () => {
  await store.linkRepository(
    {
      projectId: STAGING,
      repositoryId: 4242,
      fullName: "acme/support-agent",
      installationId: 77,
      defaultBranch: "main",
      linkedBy: "u",
    },
    db,
  );
  assert.equal((await setupLink(STAGING, 4242, db))?.granted, false);
  // Connected from the other project of the organization.
  await callback({}, { projectId: PROD });
  assert.equal((await setupLink(STAGING, 4242, db))?.granted, true);
  // Another organization's grant never counts.
  await client.exec("delete from organization_github_installations");
  await store.grantOrganizationInstallation(
    {
      organizationId: OTHER_ORG,
      installationId: 77,
      account: "acme",
      repositoryIds: [4242],
      grantedBy: "e",
    },
    db,
  );
  assert.equal((await setupLink(STAGING, 4242, db))?.granted, false);
});

test("disconnecting is refused while a project links through the installation, and names the projects", async () => {
  await callback({});
  await linkProjectRepository(
    { projectId: STAGING, repositoryId: 4242, linkedBy: "user_ana" },
    linkDeps(),
  );
  assert.deepEqual(
    await disconnectInstallation({ organizationId: ORG, installationId: 77 }, connectionDeps()),
    { ok: false, reason: "linked", projects: ["ratel-app-staging"] },
  );
  assert.equal((await store.organizationInstallations(ORG, db)).length, 1);

  await store.unlinkRepository(STAGING, 4242, db);
  assert.deepEqual(
    await disconnectInstallation({ organizationId: ORG, installationId: 77 }, connectionDeps()),
    { ok: true },
  );
  assert.deepEqual(await store.organizationInstallations(ORG, db), []);
  assert.deepEqual(
    await disconnectInstallation({ organizationId: ORG, installationId: 77 }, connectionDeps()),
    { ok: false, reason: "not_found" },
  );
});

test("a deleted installation leaves every organization", async () => {
  await callback({});
  await store.grantOrganizationInstallation(
    {
      organizationId: OTHER_ORG,
      installationId: 77,
      account: "acme",
      repositoryIds: [],
      grantedBy: "e",
    },
    db,
  );
  await store.revokeInstallation(77, db);
  assert.deepEqual(await store.organizationInstallations(ORG, db), []);
  assert.deepEqual(await store.organizationInstallations(OTHER_ORG, db), []);
});

test("the migration copies each project's grants to its organization, once, keeping push access per repository", async () => {
  await client.exec(`
    insert into project_github_installations
      (project_id, installation_id, account, repository_ids, push_access, granted_by, granted_at) values
      ('${PROD}', 77, 'acme', '{4242}', true, 'user_ana', '2026-01-01'),
      ('${STAGING}', 77, 'acme', '{5151,4242}', false, 'user_bob', '2026-02-01'),
      ('${STRANGER}', 77, 'acme', '{6262}', true, 'user_eve', '2026-03-01');
  `);
  const copy = readFileSync(
    join(MIGRATIONS_DIR, "0150_copy_project_github_installations.sql"),
    "utf8",
  );
  await client.exec(copy);
  await client.exec(copy);

  const rows = (
    await client.query<{
      organization_id: string;
      repository_ids: number[];
      push_repository_ids: number[];
      granted_by: string;
    }>(
      "select organization_id, repository_ids, push_repository_ids, granted_by from organization_github_installations order by organization_id",
    )
  ).rows.map((row) => ({
    ...row,
    repository_ids: row.repository_ids.map(Number),
    push_repository_ids: row.push_repository_ids.map(Number),
  }));
  assert.deepEqual(rows, [
    {
      organization_id: ORG,
      repository_ids: [4242, 5151],
      // 5151 came only from a grant made before the push check.
      push_repository_ids: [4242],
      granted_by: "user_bob",
    },
    {
      organization_id: OTHER_ORG,
      repository_ids: [6262],
      push_repository_ids: [6262],
      granted_by: "user_eve",
    },
  ]);
});

function repo(id: number, fullName: string) {
  return { id, fullName, defaultBranch: "main", private: true, commits: {} };
}

test("a grant that old code writes during the rollout still reaches the organization", async () => {
  // A container of the release before writes the project grant after the copy ran.
  await client.exec(`
    insert into project_github_installations
      (project_id, installation_id, account, repository_ids, push_access, granted_by) values
      ('${STAGING}', 77, 'acme', '{4242}', true, 'user_ana');
    update project_github_installations set repository_ids = '{4242,5151}', push_access = false
      where project_id = '${STAGING}';
  `);
  const [row] = await store.organizationInstallations(ORG, db);
  assert.deepEqual(row?.repositoryIds, [4242, 5151]);
  // 5151 came only with a grant without the push check.
  assert.deepEqual(row?.pushRepositoryIds, [4242]);
});

test("a link lands only while the organization's grant holds the repository: a disconnect that won the race leaves no link", async () => {
  await callback({});
  const input = {
    projectId: STAGING,
    repositoryId: 4242,
    fullName: "acme/support-agent",
    installationId: 77,
    defaultBranch: "main",
    linkedBy: "user_ana",
  };
  // The disconnect commits while the link still talks to GitHub.
  await store.disconnectOrganizationInstallation(ORG, 77, db);
  assert.equal(await store.linkGrantedRepository(input, db), false);
  assert.deepEqual(await store.listRepositoryLinks(STAGING, db), []);

  await callback({});
  assert.equal(await store.linkGrantedRepository(input, db), true);
  // A repository the grant does not hold, or another organization's project, gets no link.
  assert.equal(await store.linkGrantedRepository({ ...input, repositoryId: 6262 }, db), false);
  assert.equal(await store.linkGrantedRepository({ ...input, projectId: STRANGER }, db), false);
});

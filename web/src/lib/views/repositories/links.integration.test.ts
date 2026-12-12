import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { FakeGitHubApp } from "./github/fake";
import { webhookHandlers } from "./handlers";
import { installationHandler } from "./handlers/installation";
import { recordCommitHandler } from "./handlers/record-commit";
import { type LinkDeps, linkProjectRepository, listProjectRepositories } from "./links";
import { receiveWebhook } from "./receive";
import * as repositories from "./schema";
import * as store from "./store";

const ORG = "22222222-2222-4222-8222-222222222222";
const SUPPORT = "11111111-1111-4111-8111-111111111111";
const BILLING = "33333333-3333-4333-8333-333333333333";
const SECRET = "webhook-secret";

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

const app = new FakeGitHubApp()
  .addRepository(77, repo(4242, "acme/support-agent"))
  .addRepository(77, repo(5151, "acme/tools", "trunk"))
  .addRepository(88, repo(6262, "other-org/secret"))
  .addRepository(91, { ...repo(7171, "beluga-labs/beluga"), ownerType: "Organization" })
  .addRepository(92, { ...repo(8181, "ana/agent"), ownerType: "User" });

const deps = (): LinkDeps => ({
  app,
  installations: (projectId) => store.projectInstallations(projectId, db),
  links: (projectId) => store.listRepositoryLinks(projectId, db),
  link: (input) => store.linkRepository(input, db),
  unlink: (projectId, repositoryId) => store.unlinkRepository(projectId, repositoryId, db),
});

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: { ...platform, ...repositories } }) as unknown as ReturnType<
    typeof getDb
  >;
  await client.exec(`
    insert into projects (id, organization_id, name, slug) values
      ('${SUPPORT}', '${ORG}', 'Support', 'support'),
      ('${BILLING}', '${ORG}', 'Billing', 'billing');
  `);
});
beforeEach(async () => {
  await client.exec("delete from project_repositories; delete from project_github_installations");
  for (const projectId of [SUPPORT, BILLING]) {
    await store.grantInstallation(
      {
        projectId,
        installationId: 77,
        account: "acme",
        repositoryIds: [4242, 5151],
        grantedBy: "user_ana",
      },
      db,
    );
  }
});
after(async () => {
  await client.close();
});

const link = (projectId: string, repositoryId: number) =>
  linkProjectRepository({ projectId, repositoryId, linkedBy: "user_ana" }, deps());

test("a project links 2 repositories, listed with their installation and default branch", async () => {
  assert.equal((await link(SUPPORT, 4242)).ok, true);
  assert.equal((await link(SUPPORT, 5151)).ok, true);

  const listed = await listProjectRepositories(SUPPORT, deps());

  assert.deepEqual(
    listed.linked.map(({ fullName, installationId, defaultBranch }) => ({
      fullName,
      installationId,
      defaultBranch,
    })),
    [
      { fullName: "acme/support-agent", installationId: 77, defaultBranch: "main" },
      { fullName: "acme/tools", installationId: 77, defaultBranch: "trunk" },
    ],
  );
  assert.deepEqual(listed.available, []);
  assert.deepEqual(listed.installations, [
    { installationId: 77, account: "acme", accountType: null, reachable: true },
  ]);

  // Each installation has the type of its account. One that GitHub refuses is not reachable.
  const grant = { projectId: SUPPORT, account: "a", repositoryIds: [], grantedBy: "user_ana" };
  for (const installationId of [91, 92, 93])
    await store.grantInstallation({ ...grant, installationId }, db);
  const { installations } = await listProjectRepositories(SUPPORT, deps());
  assert.deepEqual(
    installations.map((one) => [one.installationId, one.accountType, one.reachable]).sort(),
    [
      [77, null, true],
      [91, "Organization", true],
      [92, "User", true],
      [93, null, false],
    ],
  );
});

test("one repository is linked to 2 projects", async () => {
  await link(SUPPORT, 4242);
  await link(BILLING, 4242);
  const links = await store.linksForRepository(4242, db);
  assert.deepEqual(links.map((l) => l.projectId).sort(), [SUPPORT, BILLING].sort());
});

test("a repository of the installation that the person who granted it cannot reach is not available", async () => {
  // An org-wide installation: the person who set it up reaches only acme/support-agent.
  await store.grantInstallation(
    {
      projectId: SUPPORT,
      installationId: 77,
      account: "acme",
      repositoryIds: [4242],
      grantedBy: "user_bob",
    },
    db,
  );
  assert.deepEqual(await link(SUPPORT, 5151), { ok: false, reason: "not_available" });
  const listed = await listProjectRepositories(SUPPORT, deps());
  assert.deepEqual(
    listed.available.map((r) => r.fullName),
    ["acme/support-agent"],
  );
});

test("a repository of an installation the project was not granted cannot be linked", async () => {
  assert.deepEqual(await link(SUPPORT, 6262), { ok: false, reason: "not_available" });
  assert.deepEqual(await link(SUPPORT, 999), { ok: false, reason: "not_available" });
  assert.equal((await store.listRepositoryLinks(SUPPORT, db)).length, 0);
});

test("a link queues the detection of its code agents, and a failed queue never fails it", async () => {
  const queued: Array<[string, number]> = [];
  const result = await linkProjectRepository(
    { projectId: SUPPORT, repositoryId: 4242, linkedBy: "user_ana" },
    {
      ...deps(),
      detect: async (projectId, repositoryId) => {
        queued.push([projectId, repositoryId]);
      },
    },
  );
  assert.equal(result.ok, true);
  assert.deepEqual(queued, [[SUPPORT, 4242]]);
  const again = await linkProjectRepository(
    { projectId: SUPPORT, repositoryId: 5151, linkedBy: "user_ana" },
    { ...deps(), detect: () => Promise.reject(new Error("queue down")) },
  );
  assert.equal(again.ok, true);
});

test("unlinking removes one link and makes the repository available again", async () => {
  await link(SUPPORT, 4242);
  assert.equal(await store.unlinkRepository(SUPPORT, 4242, db), true);
  assert.equal(await store.unlinkRepository(SUPPORT, 4242, db), false);
  const listed = await listProjectRepositories(SUPPORT, deps());
  assert.deepEqual(
    listed.available.map((r) => r.fullName),
    ["acme/support-agent", "acme/tools"],
  );
});

test("the installation handler is registered for both events", () => {
  const events = webhookHandlers.flatMap((handler) => handler.events);
  assert.ok(events.includes("installation"));
  assert.ok(events.includes("installation_repositories"));
});

test("an installation_repositories webhook that removes a repository removes its links", async () => {
  await link(SUPPORT, 4242);
  await link(BILLING, 4242);
  await link(SUPPORT, 5151);

  const result = await deliver("installation_repositories", {
    action: "removed",
    installation: { id: 77 },
    repositories_removed: [{ id: 4242, full_name: "acme/support-agent" }],
  });

  assert.equal(result.status, 202);
  assert.deepEqual(await store.linksForRepository(4242, db), []);
  assert.equal((await store.listRepositoryLinks(SUPPORT, db)).length, 1);
});

test("an installation webhook that deletes the installation removes its links and grants", async () => {
  await link(SUPPORT, 4242);
  await link(SUPPORT, 5151);

  const result = await deliver("installation", {
    action: "deleted",
    installation: { id: 77 },
    repositories: [{ id: 4242 }, { id: 5151 }],
  });

  assert.equal(result.status, 202);
  assert.deepEqual(await store.listRepositoryLinks(SUPPORT, db), []);
  assert.deepEqual(await store.projectInstallations(SUPPORT, db), []);
});

test("a deleted installation with no links and no repository list still loses its grants", async () => {
  const result = await deliver("installation", { action: "deleted", installation: { id: 77 } });
  assert.equal(result.status, 202);
  assert.deepEqual(await store.projectInstallations(SUPPORT, db), []);
  assert.deepEqual(await store.projectInstallations(BILLING, db), []);
});

test("a suspended installation loses its links even in a project with the flag off", async () => {
  await link(SUPPORT, 4242);
  const result = await deliver(
    "installation",
    { action: "suspend", installation: { id: 77 }, repositories: [{ id: 4242 }] },
    false,
  );
  assert.equal(result.status, 202);
  assert.deepEqual(await store.listRepositoryLinks(SUPPORT, db), []);
});

function deliver(event: string, payload: unknown, flagOn = true) {
  const body = JSON.stringify(payload);
  const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
  return receiveWebhook(
    { event, signature, body },
    {
      secret: SECRET,
      offForAll: () => false,
      linksForRepository: (id) => store.linksForRepository(id, db),
      enabled: async () => flagOn,
      recordCommit: (input) => store.recordCommit(input, db),
    },
    // The registered handlers, on the test database.
    [
      recordCommitHandler,
      installationHandler({
        revokeInstallation: (id) => store.revokeInstallation(id, db),
        unlinkInstallationRepositories: (id, ids) =>
          store.unlinkInstallationRepositories(id, ids, db),
      }),
    ],
  );
}

function repo(id: number, fullName: string, defaultBranch = "main") {
  return { id, fullName, defaultBranch, private: true, commits: {} };
}

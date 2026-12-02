import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import * as repositories from "../schema";
import { grantInstallation, linkRepository } from "../store";
import { setCiKeyId, setSetupPullRequestUrl, setupHeldElsewhere, setupLink } from "./store";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: { ...platform, ...repositories } }) as unknown as ReturnType<
    typeof getDb
  >;
  await client.exec(
    `insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Support', 'support')`,
  );
});
after(async () => {
  await client.close();
});

test("the CI key id moves only from the id the caller read: a second writer loses", async () => {
  await linkRepository(
    {
      projectId: PROJECT,
      repositoryId: 4242,
      fullName: "acme/agents",
      installationId: 77,
      defaultBranch: "main",
      linkedBy: "u",
    },
    db,
  );
  const keys = (
    await client.query<{ id: string }>(
      `insert into api_keys (project_id, key_hash, key_prefix) values ('${PROJECT}', 'a', 'a'), ('${PROJECT}', 'b', 'b') returning id`,
    )
  ).rows.map((r) => r.id) as [string, string];

  assert.equal(await setCiKeyId(PROJECT, 4242, keys[0], null, db), true);
  // A second writer that also read "no key" loses.
  assert.equal(await setCiKeyId(PROJECT, 4242, keys[1], null, db), false);
  assert.equal((await setupLink(PROJECT, 4242, db))?.ciApiKeyId, keys[0]);
  assert.equal(await setCiKeyId(PROJECT, 4242, keys[1], keys[0], db), true);
  assert.equal((await setupLink(PROJECT, 4242, db))?.ciApiKeyId, keys[1]);
});

test("a link is granted only while a push grant of its installation holds the repository (A1-1)", async () => {
  await linkRepository(
    {
      projectId: PROJECT,
      repositoryId: 5151,
      fullName: "acme/granted",
      installationId: 88,
      defaultBranch: "main",
      linkedBy: "u",
    },
    db,
  );
  assert.equal((await setupLink(PROJECT, 5151, db))?.granted, false);

  // A grant from before the push check: its repositories may be read-only.
  await client.exec(
    `insert into project_github_installations (project_id, installation_id, account, repository_ids, granted_by) values ('${PROJECT}', 88, 'acme', '{5151}', 'u')`,
  );
  assert.equal((await setupLink(PROJECT, 5151, db))?.granted, false);

  await grantInstallation(
    {
      projectId: PROJECT,
      installationId: 88,
      account: "acme",
      repositoryIds: [5151],
      grantedBy: "u",
    },
    db,
  );
  assert.equal((await setupLink(PROJECT, 5151, db))?.granted, true);

  // A new grant without the repository: the person lost push access to it.
  await grantInstallation(
    { projectId: PROJECT, installationId: 88, account: "acme", repositoryIds: [1], grantedBy: "u" },
    db,
  );
  assert.equal((await setupLink(PROJECT, 5151, db))?.granted, false);
});

test("the CI setup of a repository is held elsewhere when another project's link has its key or its pull request (A2-1)", async () => {
  const other = "33333333-3333-4333-8333-333333333333";
  await client.exec(
    `insert into projects (id, organization_id, name, slug) values ('${other}', '${ORG}', 'Other', 'other')`,
  );
  for (const projectId of [PROJECT, other]) {
    await linkRepository(
      {
        projectId,
        repositoryId: 6161,
        fullName: "acme/shared",
        installationId: 99,
        defaultBranch: "main",
        linkedBy: "u",
      },
      db,
    );
  }
  assert.equal(await setupHeldElsewhere(PROJECT, 6161, db), false);

  await setSetupPullRequestUrl(other, 6161, "https://github.com/acme/shared/pull/1", [], db);
  assert.equal(await setupHeldElsewhere(PROJECT, 6161, db), true);
  // The project's own setup never counts.
  assert.equal(await setupHeldElsewhere(other, 6161, db), false);

  await client.exec(
    `update project_repositories set setup_pull_request_url = null where project_id = '${other}'`,
  );
  const [key] = (
    await client.query<{ id: string }>(
      `insert into api_keys (project_id, key_hash, key_prefix) values ('${other}', 'c', 'c') returning id`,
    )
  ).rows;
  await setCiKeyId(other, 6161, key?.id ?? null, null, db);
  assert.equal(await setupHeldElsewhere(PROJECT, 6161, db), true);
});

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import * as repositories from "../schema";
import { linkRepository } from "../store";
import { setCiKeyId, setupLink } from "./store";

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

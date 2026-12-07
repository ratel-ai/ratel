import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { queueDetection } from "./queue";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: platform }) as unknown as ReturnType<typeof getDb>;
  await client.exec(
    `insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'A', 'a');`,
  );
});

after(async () => {
  await client.close();
});

const queued = async () =>
  (
    await client.query<{ status: string; payload: unknown }>(
      "select status, payload from jobs where kind = 'repository_detect' order by created_at, id",
    )
  ).rows;

test("a burst of pushes to one repository waits as one job, with the latest commit", async () => {
  const first = await queueDetection(
    { projectId: PROJECT, repositoryId: 4242, sha: "a".repeat(40) },
    db,
  );
  const second = await queueDetection(
    { projectId: PROJECT, repositoryId: 4242, sha: "b".repeat(40) },
    db,
  );
  const other = await queueDetection({ projectId: PROJECT, repositoryId: 5151 }, db);
  assert.equal(second.id, first.id);
  assert.notEqual(other.id, first.id);
  assert.deepEqual(await queued(), [
    { status: "queued", payload: { repositoryId: 4242, sha: "b".repeat(40) } },
    { status: "queued", payload: { repositoryId: 5151 } },
  ]);
});

test("a running detection does not take the new commit: a new job waits", async () => {
  await client.exec("update jobs set status = 'running' where payload->>'repositoryId' = '4242'");
  const next = await queueDetection(
    { projectId: PROJECT, repositoryId: 4242, sha: "c".repeat(40) },
    db,
  );
  const rows = await client.query<{ id: string; status: string }>(
    "select id, status from jobs where payload->>'repositoryId' = '4242' order by status",
  );
  assert.deepEqual(
    rows.rows.map((row) => row.status),
    ["queued", "running"],
  );
  assert.equal(rows.rows[0].id, next.id);
});

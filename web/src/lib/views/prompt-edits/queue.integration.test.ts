import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { JobsDb } from "@/lib/jobs/queries";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { queuePromptEdits } from "./queue";
import { ORG, PROJECT } from "./test-support";

async function setup() {
  const client = await createMigratedPGlite();
  await client.exec(
    `insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
     insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'P', 'p');`,
  );
  return { client, db: drizzle(client) as unknown as JobsDb };
}

test("one waiting job covers the same ask; a redraft of a prompt is queued apart", async () => {
  const { client, db } = await setup();
  const on = { db, enabled: async () => true };
  await queuePromptEdits(PROJECT, {}, on);
  await queuePromptEdits(PROJECT, {}, on);
  await queuePromptEdits(PROJECT, { redraft: true, promptId: "p1", requestedBy: "u1" }, on);
  await queuePromptEdits(PROJECT, { redraft: true, promptId: "p1", requestedBy: "u2" }, on);
  const rows = await client.query<{ payload: unknown }>(
    "select payload from jobs where kind = 'propose_prompt_edits' order by created_at",
  );
  assert.deepEqual(
    rows.rows.map((row) => row.payload),
    [{}, { redraft: true, promptId: "p1", requestedBy: "u1" }],
  );
  // Off: nothing.
  assert.deepEqual(await queuePromptEdits(PROJECT, {}, { db, enabled: async () => false }), {
    queued: false,
  });
});

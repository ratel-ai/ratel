import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { getProjectHomeEntityCounts } from "./queries";

/**
 * The home recap's counts: every skill of the project (Postgres, the real migrations in PGlite),
 * and the experiments with a named arm inside the window (the spans in ClickHouse).
 */
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
/** A project with no span in the test process's ClickHouse, which the tests share. */
const EMPTY_PROJECT_ID = "44444444-4444-4444-8444-444444444444";

async function setup(): Promise<{ client: PGlite; db: ReturnType<typeof drizzle<typeof schema>> }> {
  const client = await createMigratedPGlite();
  await client.exec(
    `insert into organizations (id, name, slug) values ('${ORG_ID}', 'Acme', 'acme');
     insert into projects (id, organization_id, name, slug) values
       ('${PROJECT_ID}', '${ORG_ID}', 'P', 'p'),
       ('${OTHER_PROJECT_ID}', '${ORG_ID}', 'O', 'o'),
       ('${EMPTY_PROJECT_ID}', '${ORG_ID}', 'E', 'e');`,
  );
  return { client, db: drizzle(client, { schema }) };
}

let sequence = 0;
async function storeSpan(
  projectId: string,
  startedAt: string,
  experiment: { name: string | null; arm: string | null },
): Promise<void> {
  sequence += 1;
  const at = new Date(startedAt);
  await seedSpans([
    {
      id: `00000000-0000-8000-8000-${sequence.toString(16).padStart(12, "0")}`,
      projectId,
      traceId: "0123456789abcdef0123456789abcdef",
      spanId: sequence.toString(16).padStart(16, "0"),
      name: "agent.run",
      kind: 1,
      spanClass: "other",
      startedAt: at,
      endedAt: at,
      durationMs: 0,
      statusCode: 1,
      experimentName: experiment.name,
      experimentArm: experiment.arm,
      experimentAttrs: {},
      attributes: {},
    },
  ]);
}

test("counts the project's skills of every status and its experiments with an arm in the window", async () => {
  const { client, db } = await setup();
  await client.exec(`
    insert into skills (project_id, name, status) values
      ('${PROJECT_ID}', 'draft-skill', 'draft'),
      ('${PROJECT_ID}', 'live-skill', 'published'),
      ('${PROJECT_ID}', 'old-skill', 'archived'),
      ('${OTHER_PROJECT_ID}', 'their-skill', 'published');
  `);
  // Two arms of one experiment count once; a second experiment counts too.
  await storeSpan(PROJECT_ID, "2026-07-02T10:00:00Z", { name: "rerank", arm: "control" });
  await storeSpan(PROJECT_ID, "2026-07-02T11:00:00Z", { name: "rerank", arm: "shadow" });
  await storeSpan(PROJECT_ID, "2026-07-03T10:00:00Z", { name: "bm25-k", arm: "k10" });
  // No arm, a blank arm, outside the window, another project: none count.
  await storeSpan(PROJECT_ID, "2026-07-02T12:00:00Z", { name: "no-arm", arm: null });
  await storeSpan(PROJECT_ID, "2026-07-02T12:00:00Z", { name: "blank-arm", arm: " " });
  await storeSpan(PROJECT_ID, "2026-06-30T23:59:59Z", { name: "before", arm: "a" });
  await storeSpan(PROJECT_ID, "2026-07-08T00:00:00Z", { name: "after", arm: "a" });
  await storeSpan(OTHER_PROJECT_ID, "2026-07-02T10:00:00Z", { name: "theirs", arm: "a" });

  const counts = await getProjectHomeEntityCounts(
    PROJECT_ID,
    new Date("2026-07-01T00:00:00Z"),
    new Date("2026-07-08T00:00:00Z"),
    db,
  );

  assert.deepEqual(counts, { skills: 3, activeExperiments: 2 });
});

test("an empty project counts nothing", async () => {
  const { db } = await setup();

  assert.deepEqual(
    await getProjectHomeEntityCounts(
      EMPTY_PROJECT_ID,
      new Date("2026-07-01T00:00:00Z"),
      new Date("2026-07-08T00:00:00Z"),
      db,
    ),
    { skills: 0, activeExperiments: 0 },
  );
});

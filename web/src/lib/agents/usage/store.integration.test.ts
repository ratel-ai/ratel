import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { agentUsage } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { agentUsageByAgent } from "./store";

const ORG = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG = "44444444-4444-4444-8444-444444444444";
const PROJECT = "11111111-1111-4111-8111-111111111111";

let client: PGlite;
let db: ReturnType<typeof getDb>;

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Site Copilot', 'site');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  const row = (organizationId: string, createdAt: Date, costUsd: number) => ({
    organizationId,
    projectId: PROJECT,
    userId: "user_1",
    agent: "project",
    model: "claude-sonnet-5-5",
    inputTokens: 1000,
    outputTokens: 100,
    cachedTokens: 10,
    costUsd,
    createdAt,
  });
  await db
    .insert(agentUsage)
    .values([
      row(ORG, new Date("2026-11-28T00:00:00Z"), 0.02),
      row(ORG, new Date("2026-11-29T00:00:00Z"), 0.03),
      row(ORG, new Date("2026-10-01T00:00:00Z"), 9),
      row(OTHER_ORG, new Date("2026-11-29T00:00:00Z"), 5),
    ]);
});

after(async () => {
  await client.close();
});

test("usage per agent sums the organization's calls in the window, with the project's name", async () => {
  const rows = await agentUsageByAgent(db, ORG, new Date("2026-11-22T00:00:00Z"));
  assert.deepEqual(rows, [
    {
      agent: "project",
      projectId: PROJECT,
      projectName: "Site Copilot",
      calls: 2,
      inputTokens: 2000,
      outputTokens: 200,
      cachedTokens: 20,
      costUsd: 0.05,
    },
  ]);
});

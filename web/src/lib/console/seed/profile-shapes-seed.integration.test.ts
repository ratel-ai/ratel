import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { contentSeen } from "@/lib/readings/trace-signals/run-steps/content";
import { buildSetupFacts } from "@/lib/readings/trace-signals/setup-facts";
import { loadSetupCounts } from "@/lib/readings/trace-signals/setup-facts-query";
import { seedProfileShapes } from "./profile-shapes-seed";

/** The two seeds through the real traces route: what content each holds, as `runSteps` reads it (ADR-0020). */

test("the agent host seed holds no model call, the content-off seed model calls with their words off", async () => {
  const client = await createMigratedPGlite();
  await client.exec(
    `insert into organizations (id, name, slug) values ('${LOCAL_ORGANIZATION_ID}', 'Acme', 'acme')`,
  );
  const db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  const anchorMs = Date.parse("2026-11-20T00:00:00Z");
  const seeded = await seedProfileShapes({ organizationId: LOCAL_ORGANIZATION_ID, anchorMs }, db);
  const window = { start: new Date(anchorMs - 15 * 86_400_000), end: new Date(anchorMs) };
  const [host, chat] = await Promise.all(
    seeded.map(async (shape) =>
      contentSeen(buildSetupFacts(await loadSetupCounts(shape.projectId, window, db))),
    ),
  );
  assert.equal(host, "none_by_design");
  assert.equal(chat, "structure_only");
  await client.close();
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { detectProfile } from "@/lib/readings/trace-signals/project-profile";
import { loadSetupCounts } from "@/lib/readings/trace-signals/setup-facts-query";
import { seedProfileShapes } from "./profile-shapes-seed";

/** The two RTL-410 seeds through the real traces route: each reads as what it is. */

test("the agent host seed reads as an agent host, the content-off seed as a chat with its words off", async () => {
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
      detectProfile(await loadSetupCounts(shape.projectId, window, db, { spanShapes: true })),
    ),
  );
  assert.deepEqual(host, { watch: "agent_host", content: "none_by_design" });
  assert.deepEqual(chat, { watch: "conversational", content: "structure_only" });
  await client.close();
});

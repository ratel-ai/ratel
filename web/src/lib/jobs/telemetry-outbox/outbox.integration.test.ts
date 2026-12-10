import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  clearChanged,
  markChanged,
  outboxLagMs,
  readChanged,
  readCopyCursor,
  writeCopyCursor,
} from "./outbox";

const P = "11111111-1111-4111-8111-111111111111";

async function setup() {
  const client = await createMigratedPGlite();
  return drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
}

test("markChanged writes nothing without a ClickHouse URL", async () => {
  const db = await setup();
  await markChanged(db, "traces", [{ projectId: P, key: "t1" }], false);
  assert.deepEqual(await readChanged(db, "traces", 10), []);
  assert.equal(await outboxLagMs(db, "traces"), 0);
});

test("markChanged writes each key once, per table, and a copy clears what it read", async () => {
  const db = await setup();
  await markChanged(
    db,
    "traces",
    [
      { projectId: P, key: "t1" },
      { projectId: P, key: "t1" },
      { projectId: P, key: "t2" },
    ],
    true,
  );
  await markChanged(db, "scorers", [{ projectId: P, key: "c1" }], true);
  const traces = await readChanged(db, "traces", 10);
  assert.deepEqual(
    traces.map((entry) => entry.key),
    ["t1", "t2"],
  );
  assert.ok((await outboxLagMs(db, "traces")) >= 0);
  await clearChanged(
    db,
    traces.map((entry) => entry.id),
  );
  assert.deepEqual(await readChanged(db, "traces", 10), []);
  assert.equal((await readChanged(db, "scorers", 10)).length, 1);
});

test("a copy cursor starts at the epoch and only moves forward", async () => {
  const db = await setup();
  const start = await readCopyCursor(db, "spans");
  assert.equal(start.rowId, "00000000-0000-0000-0000-000000000000");
  const later = {
    receivedAt: "2026-12-01 10:00:00.000002+00",
    rowId: "00000000-0000-8000-8000-000000000002",
  };
  const earlier = {
    receivedAt: "2026-12-01 10:00:00.000001+00",
    rowId: "00000000-0000-8000-8000-000000000009",
  };
  await writeCopyCursor(db, "spans", later);
  await writeCopyCursor(db, "spans", earlier);
  const now = await readCopyCursor(db, "spans");
  assert.equal(now.rowId, later.rowId);
  assert.match(now.receivedAt, /10:00:00\.000002/);
});

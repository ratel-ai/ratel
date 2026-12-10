import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  clearChanged,
  markChanged,
  markChangedRows,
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

test("markChangedRows marks the rows an update or a delete changed, in the same statement", async () => {
  const db = await setup();
  await db.execute(sql`create table t (project_id uuid, id text, v int)`);
  await db.execute(sql`insert into t values (${P}::uuid, 'a', 1), (${P}::uuid, 'b', 1)`);
  const updated = await db.execute(
    markChangedRows(
      "spans",
      sql`update t set v = 2 where id = 'a' returning project_id, id as row_key`,
      undefined,
      true,
    ),
  );
  assert.equal((updated as unknown as { rows: unknown[] }).rows.length, 1);
  await db.execute(
    markChangedRows(
      "spans",
      sql`delete from t where id in (select id from picked) returning project_id, id as row_key`,
      sql`picked as (select 'b' as id)`,
      true,
    ),
  );
  assert.deepEqual(
    (await readChanged(db, "spans", 10)).map((entry) => entry.key),
    ["a", "b"],
  );
  // Without a ClickHouse URL the statement still changes the rows, and marks none.
  await db.execute(
    markChangedRows(
      "spans",
      sql`update t set v = 3 returning project_id, id as row_key`,
      undefined,
      false,
    ),
  );
  assert.equal((await readChanged(db, "spans", 10)).length, 2);
});

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { searchTraceIds } from "./queries";

/**
 * Quality v2's read of search events gives the same answer from ClickHouse as from Postgres
 * (RTL-2267): each sighting's trace, matched on its search id or event id and its own instant.
 * Events are seeded in Postgres and reach ClickHouse through the backfill. Without
 * `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "77777777-7777-4777-8777-777777777777";
const EVENT = "eeeeeeee-eeee-4eee-8eee-000000000002";
const WINDOW = { since: new Date("2026-11-01T00:00:00Z"), until: new Date("2026-11-03T00:00:00Z") };
let client: PGlite;
let db: ReturnType<typeof getDb>;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  await seed();
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, db, [PROJECT, OTHER], new Date("2026-11-04T00:00:00Z").getTime());
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await client.close();
});

test("the traces of search sightings, by search id and by event id", { skip }, async () => {
  const sightings = [
    { selectionId: "sel-1", occurredAt: new Date("2026-11-02T09:00:00Z") },
    { selectionId: EVENT, occurredAt: new Date("2026-11-02T10:00:00.123Z") },
    { selectionId: "sel-reused", occurredAt: new Date("2026-11-02T11:00:00Z") },
    { selectionId: "sel-none", occurredAt: new Date("2026-11-02T12:00:00Z") },
  ];
  const traces = await same("searchTraceIds", async () => [
    ...(await searchTraceIds(PROJECT, sightings, WINDOW, db)),
  ]);
  assert.deepEqual(traces.sort(), [
    [EVENT, "t2"],
    ["sel-1", "t1"],
    ["sel-reused", "t3"],
  ]);
  const plain = await same("searchTraceIds without event ids", async () => [
    ...(await searchTraceIds(PROJECT, sightings.slice(0, 1), WINDOW, db)),
  ]);
  assert.deepEqual(plain, [["sel-1", "t1"]]);
  assert.deepEqual(
    await same("searchTraceIds none", async () => [
      ...(await searchTraceIds(PROJECT, [], WINDOW, db)),
    ]),
    [],
  );
});

async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", () => {
    assert.equal(telemetryReadStore(), "clickhouse");
    return read();
  });
  assert.deepEqual(fromCh, pg, label);
  return pg;
}

/**
 * Searches: sel-1 on t1; an event matched by its own id on t2; sel-reused twice (the other time,
 * a day later, outside the window); one with no trace, one of another type, one in another
 * project, one before the window.
 */
async function seed(): Promise<void> {
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'), ('${OTHER}', '${ORG}', 'Other', 'other');
  `);
  let n = 0;
  const event = (
    project: string,
    type: string,
    searchId: string | null,
    traceId: string | null,
    at: string,
    id?: string,
  ) => {
    n += 1;
    return client.query(
      `insert into trace_events (id, project_id, type, search_id, trace_id, client_event_id, occurred_at, payload)
       values ($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb)`,
      [
        id ?? `eeeeeeee-eeee-4eee-8eee-${String(100 + n).padStart(12, "0")}`,
        project,
        type,
        searchId,
        traceId,
        `c-${n}`,
        at,
      ],
    );
  };
  await event(PROJECT, "search", "sel-1", "t1", "2026-11-02T09:00:00Z");
  await event(PROJECT, "search", null, "t2", "2026-11-02T10:00:00.123Z", EVENT);
  await event(PROJECT, "search", "sel-reused", "t3", "2026-11-02T11:00:00Z");
  await event(PROJECT, "search", "sel-reused", "t4", "2026-11-03T11:00:00Z");
  await event(PROJECT, "search", "sel-none", null, "2026-11-02T12:00:00Z");
  await event(PROJECT, "skill_search", "sel-1", "t5", "2026-11-02T09:00:00Z");
  await event(OTHER, "search", "sel-1", "t6", "2026-11-02T09:00:00Z");
  await event(PROJECT, "search", "sel-1", "t7", "2026-10-31T09:00:00Z");
}

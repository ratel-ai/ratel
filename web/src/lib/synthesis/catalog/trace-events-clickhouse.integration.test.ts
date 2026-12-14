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
import { getRuntimeSkillCatalogEntries, getSkillCatalogAdoption } from "./runtime-reads";

/**
 * The Catalog's runtime reads take their trace events from ClickHouse as from Postgres
 * (RTL-2268): the skills only events name, with their last time, and whether a runtime loaded
 * the current v2 catalog. The events reach ClickHouse through the backfill. Without
 * `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const BARE = "11111111-1111-4111-8111-111111111112";
const NONE = "11111111-1111-4111-8111-111111111113";
const NOW = new Date("2026-11-05T12:00:00Z");

type Db = ReturnType<typeof getDb>;
let client: PGlite;
let db: Db;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  client = await createMigratedPGlite();
  await seed();
  db = drizzle(client, { schema }) as unknown as Db;
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, db, [PROJECT, BARE, NONE], NOW.getTime());
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await client.close();
});

test("the skills the events name, beside the runtime's definitions", { skip }, async () => {
  const entries = await same("getRuntimeSkillCatalogEntries", () =>
    getRuntimeSkillCatalogEntries(PROJECT, db),
  );
  assert.deepEqual(
    entries.map((entry) => [entry.name, entry.provenance, entry.lastSeenAt.toISOString()]),
    [
      ["defined", "events", "2026-11-01T00:00:00.000Z"],
      ["observed_a", "observed", "2026-11-04T10:00:00.123Z"],
      ["observed_b", "observed", "2026-11-03T09:00:00.000Z"],
    ],
  );
});

test("whether a runtime loaded the current v2 catalog", { skip }, async () => {
  assert.equal(await same("adoption seen", () => getSkillCatalogAdoption(PROJECT, db)), true);
  assert.equal(await same("adoption not seen", () => getSkillCatalogAdoption(BARE, db)), false);
  assert.equal(await same("no evidence", () => getSkillCatalogAdoption(NONE, db)), null);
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
 * PROJECT: a defined skill (also in events), two skills only events name (one with only a receipt
 * time, one with microseconds), catalog versions v1 and v2 (current v2). BARE: current v2, only v1
 * seen. NONE: current v2, no version in its events.
 */
async function seed(): Promise<void> {
  const event = (
    n: number,
    project: string,
    skill: string | null,
    version: string | null,
    occurred: string | null,
    received: string,
  ) =>
    `('00000000-0000-4000-8000-00000000000${n}', '${project}', 'skill_invoke', 'c${n}', ${skill ? `'${skill}'` : "null"},
      ${version ? `'${version}'` : "null"}, ${occurred ? `'${occurred}'` : "null"}, '${received}', '{}')`;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug, catalog_version_v2) values
      ('${PROJECT}', '${ORG}', 'A', 'a', 'v2'), ('${BARE}', '${ORG}', 'B', 'b', 'v2'),
      ('${NONE}', '${ORG}', 'C', 'c', 'v2');
    insert into runtime_catalog_entries (project_id, kind, entry_id, name, description, searchable_description,
        searchable_description_overridden, content_hash, last_seen_at) values
      ('${PROJECT}', 'skill', 'e-defined', 'defined', 'd', 'd', false, 'h', '2026-11-01T00:00:00Z');
    insert into trace_events (id, project_id, type, client_event_id, skill_id, catalog_version, occurred_at, received_at, payload) values
      ${event(1, PROJECT, "defined", "v1", "2026-11-02T00:00:00Z", "2026-11-02T00:00:01Z")},
      ${event(2, PROJECT, "observed_a", "v2", "2026-11-03T00:00:00Z", "2026-11-03T00:00:01Z")},
      ${event(3, PROJECT, "observed_a", null, null, "2026-11-04T10:00:00.123Z")},
      ${event(4, PROJECT, "observed_b", null, "2026-11-03T09:00:00Z", "2026-11-03T09:00:01Z")},
      ${event(5, PROJECT, null, null, "2026-11-03T09:00:00Z", "2026-11-03T09:00:01Z")},
      ${event(6, BARE, "x", "v1", "2026-11-03T09:00:00Z", "2026-11-03T09:00:01Z")},
      ${event(7, NONE, "y", null, "2026-11-03T09:00:00Z", "2026-11-03T09:00:01Z")};
  `);
}

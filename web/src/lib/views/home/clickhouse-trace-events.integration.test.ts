import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { hasModelCall } from "./first-data";
import { countSdkActivity, countSdkActivityByDay, latestSdkEventAt } from "./overview-reads";

/**
 * Overview's reads of `trace_events` give the same answer from ClickHouse as from Postgres
 * (RTL-2267): whether a span gave a model call, the SDK activity of a window (in all and by day),
 * and the newest SDK event. Events are seeded in Postgres and reach ClickHouse through the
 * backfill. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const EMPTY = "77777777-7777-4777-8777-777777777777";
const NOW = new Date("2026-11-05T00:00:00Z");
const WINDOW = { since: new Date("2026-11-01T00:00:00Z"), until: new Date("2026-11-04T00:00:00Z") };

let client: PGlite;
// biome-ignore lint/suspicious/noExplicitAny: each reader takes its own narrow Drizzle type.
let db: any;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  client = await createMigratedPGlite();
  db = drizzle(client, { schema });
  await seed();
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, db, [PROJECT, EMPTY], NOW.getTime());
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await client.close();
});

test("whether the project's spans gave a model call", { skip }, async () => {
  assert.equal(await same("hasModelCall", () => hasModelCall(PROJECT, db)), true);
  assert.equal(await same("hasModelCall empty", () => hasModelCall(EMPTY, db)), false);
});

test("the SDK activity of a window", { skip }, async () => {
  const activity = await same("countSdkActivity", () => countSdkActivity(PROJECT, WINDOW, db));
  assert.deepEqual(activity, { searches: 2, toolCalls: 1, skillRuns: 1 });
});

test("the SDK activity of a window by day", { skip }, async () => {
  const days = await same("countSdkActivityByDay", () =>
    countSdkActivityByDay(PROJECT, WINDOW, db),
  );
  assert.deepEqual(
    days.map((day) => day.day),
    ["2026-11-01", "2026-11-02"],
  );
});

test("the newest SDK event", { skip }, async () => {
  const latest = await same("latestSdkEventAt", () => latestSdkEventAt(PROJECT, db));
  assert.equal(latest?.toISOString(), "2026-11-04T10:00:00.123Z");
  assert.equal(await same("latestSdkEventAt empty", () => latestSdkEventAt(EMPTY, db)), null);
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
 * In the window: two searches (one on its received time only, late on 1 Nov UTC), a tool call,
 * a skill run, a model call and an event type Overview does not count. After it: a search.
 */
async function seed(): Promise<void> {
  const row = (n: number, type: string, at: string | null, received = at) =>
    `('e0000000-0000-4000-8000-00000000000${n}', '${PROJECT}', '${type}', 'c${n}',
      ${at ? `'${at}'` : "null"}, '${received}', 'runtime', '{}')`;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'), ('${EMPTY}', '${ORG}', 'Empty', 'empty');
    insert into trace_events (id, project_id, type, client_event_id, occurred_at, received_at,
        ingest_source, payload) values
      ${row(1, "search", "2026-11-02T09:00:00Z")},
      ${row(2, "search", null, "2026-11-01T23:59:59.5Z")},
      ${row(3, "invoke_start", "2026-11-02T09:00:01Z")},
      ${row(4, "skill_invoke", "2026-11-02T09:00:02Z")},
      ${row(5, "otlp_model_call", "2026-11-02T09:00:03Z")},
      ${row(6, "invoke_end", "2026-11-02T09:00:04Z")},
      ${row(7, "search", "2026-11-04T10:00:00.123456Z")};
  `);
}

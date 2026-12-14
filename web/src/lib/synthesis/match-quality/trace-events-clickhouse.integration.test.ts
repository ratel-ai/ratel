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
import { loadInvokedToolsBySearchId, observeRetrieval } from "./evidence";
import {
  countCapturedSearches,
  countCapturedSearchesPerWindow,
  listSearchTelemetryProjects,
  loadSearchSelections,
} from "./search-source";

/**
 * Match quality reads its searches, their tool hits and the invocations that followed them from
 * ClickHouse as from Postgres (RTL-2268): each read gives the same answer on both stores. The
 * events are seeded in Postgres and reach ClickHouse through the backfill. Without
 * `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222221";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "11111111-1111-4111-8111-111111111112";
const QUIET = "11111111-1111-4111-8111-111111111113";
const NOW = new Date("2026-11-01T00:00:00Z");
const WINDOW = { since: new Date("2026-10-20T00:00:00Z"), until: new Date("2026-10-30T00:00:00Z") };

type Db = ReturnType<typeof getDb>;
let client: PGlite;
let db: Db;
let chServer: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  client = await createMigratedPGlite();
  await seed();
  db = drizzle(client, { schema }) as unknown as Db;
  chServer = await createRqlTestClickHouse();
  await backfillToClickHouse(chServer, db, [PROJECT, OTHER, QUIET], NOW.getTime());
  restore = await setClickHouseForWrites(chServer.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await chServer.drop();
  await client.close();
});

test("the captured searches of a window", { skip }, async () => {
  const n = await same("countCapturedSearches", () => countCapturedSearches(PROJECT, WINDOW, db));
  assert.equal(n, 3);
});

test("the captured searches per window, and the earliest", { skip }, async () => {
  const found = await same("countCapturedSearchesPerWindow", async () => {
    const { counts, earliest } = await countCapturedSearchesPerWindow(
      PROJECT,
      [3, 7, 30],
      db,
      NOW.getTime(),
    );
    return { counts: [...counts.entries()], earliest };
  });
  assert.deepEqual(found.counts, [
    [3, 1],
    [7, 2],
    [30, 4],
  ]);
  assert.ok(found.earliest);
  const none = await same("countCapturedSearchesPerWindow empty", async () => {
    const { counts, earliest } = await countCapturedSearchesPerWindow(
      QUIET,
      [7],
      db,
      NOW.getTime(),
    );
    return { counts: [...counts.entries()], earliest };
  });
  assert.deepEqual(none, { counts: [[7, 0]], earliest: null });
});

test("the projects with captured searches", { skip }, async () => {
  const projects = await same("listSearchTelemetryProjects", async () =>
    (await listSearchTelemetryProjects(WINDOW, db)).sort(),
  );
  assert.deepEqual(projects, [PROJECT, OTHER].sort());
});

test("a window's searches as selections, with their tool hits", { skip }, async () => {
  const all = await same("loadSearchSelections", () => loadSearchSelections(PROJECT, WINDOW, db));
  assert.equal(all.selections.length, 3);
  assert.deepEqual(all.selections[0]?.arms[0]?.resultIds, ["refund_order", "get_order"]);
  const capped = await same("loadSearchSelections capped", () =>
    loadSearchSelections(PROJECT, WINDOW, db, 2),
  );
  assert.equal(capped.diagnostics.truncated, true);
});

test("the tool each search led to", { skip }, async () => {
  const invoked = await same("loadInvokedToolsBySearchId", async () => [
    ...(await loadInvokedToolsBySearchId(PROJECT, ["s-1", "s-2", "s-9"], WINDOW, db)).entries(),
  ]);
  assert.deepEqual(invoked.sort(), [
    ["s-1", "refund_order"],
    ["s-2", "get_order"],
  ]);
});

test("the retrieval stages the searches reported", { skip }, async () => {
  const observed = await same("observeRetrieval", () => observeRetrieval(PROJECT, WINDOW, db));
  assert.deepEqual(observed, { stages: ["bm25", "dense"], topK: 8, samples: 2 });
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
 * PROJECT: three searches with text in the window (one with hits, two with search ids), one
 * without text, one before the window, and invocations: the first one after s-1 wins, s-2's is
 * an hour after the window's end. OTHER: one search in the window. QUIET: none.
 */
async function seed(): Promise<void> {
  const id = (n: number) => `44444444-4444-4444-8444-4444444444${String(n).padStart(2, "0")}`;
  const event = (
    n: number,
    project: string,
    type: string,
    at: string | null,
    fields: { query?: string; searchId?: string; toolId?: string; topK?: number; payload?: string },
  ) =>
    `('${id(n)}', '${project}', '${type}', 'c${n}', ${at ? `'${at}'` : "null"}, '${at ?? "2026-10-25T00:00:00Z"}',
      ${fields.query ? `'${fields.query}'` : "null"}, ${fields.searchId ? `'${fields.searchId}'` : "null"},
      ${fields.toolId ? `'${fields.toolId}'` : "null"}, ${fields.topK ?? "null"}, '${fields.payload ?? "{}"}', 'runtime')`;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Org', 'org');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'A', 'a'), ('${OTHER}', '${ORG}', 'B', 'b'), ('${QUIET}', '${ORG}', 'C', 'c');
    insert into trace_events (id, project_id, type, client_event_id, occurred_at, received_at, query, search_id, tool_id, top_k, payload, ingest_source) values
      ${event(1, PROJECT, "search", "2026-10-21T10:00:00.123456Z", { query: "refund my order", topK: 5, payload: '{"stages": ["bm25", "dense"]}' })},
      ${event(2, PROJECT, "search", "2026-10-26T10:00:00Z", { query: "where is my order", searchId: "s-1", payload: '{"stages": "bm25 -> dense"}' })},
      ${event(3, PROJECT, "search", "2026-10-29T10:00:00Z", { query: "cancel", searchId: "s-2", topK: 8 })},
      ${event(4, PROJECT, "search", "2026-10-27T10:00:00Z", {})},
      ${event(5, PROJECT, "search", "2026-10-05T10:00:00Z", { query: "old" })},
      ${event(6, PROJECT, "invoke_start", "2026-10-26T10:00:05Z", { searchId: "s-1", toolId: "refund_order" })},
      ${event(7, PROJECT, "invoke_end", "2026-10-26T10:00:09Z", { searchId: "s-1", toolId: "get_order" })},
      ${event(8, PROJECT, "invoke_start", "2026-10-30T00:30:00Z", { searchId: "s-2", toolId: "get_order" })},
      ${event(9, PROJECT, "invoke_start", "2026-10-30T02:00:00Z", { searchId: "s-9", toolId: "late" })},
      ${event(10, OTHER, "search", "2026-10-22T10:00:00Z", { query: "other" })};
    insert into trace_event_hits (trace_event_id, project_id, rank, target_type, target_id, score) values
      ('${id(1)}', '${PROJECT}', 1, 'tool', 'get_order', 0.5),
      ('${id(1)}', '${PROJECT}', 0, 'tool', 'refund_order', 0.9),
      ('${id(1)}', '${PROJECT}', 2, 'skill', 'refunds', 0.2);
  `);
}

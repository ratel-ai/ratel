import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { BuildableTraceEvent } from "@/lib/ingest/trace-events/clickhouse-write";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { loadInvokedToolsBySearchId, observeRetrieval } from "./evidence";
import {
  countCapturedSearches,
  countCapturedSearchesPerWindow,
  listSearchTelemetryProjects,
  loadSearchSelections,
} from "./search-source";

/**
 * Match quality reads its searches, their tool hits and the invocations that followed them from
 * ClickHouse (RTL-2268). The events are seeded in ClickHouse (the test preload gives this process
 * its own database); the projects are in Postgres.
 */

const ORG = "22222222-2222-4222-8222-222222222221";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "11111111-1111-4111-8111-111111111112";
const QUIET = "11111111-1111-4111-8111-111111111113";
const NOW = new Date("2026-11-01T00:00:00Z");
const WINDOW = { since: new Date("2026-10-20T00:00:00Z"), until: new Date("2026-10-30T00:00:00Z") };

type Db = ReturnType<typeof getDb>;
let client: PGlite;
let db: Db;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await seed();
});

after(async () => {
  await client.close();
});

test("the captured searches of a window", async () => {
  const n = await countCapturedSearches(PROJECT, WINDOW);
  assert.equal(n, 3);
});

test("the captured searches per window, and the earliest", async () => {
  const found = await countCapturedSearchesPerWindow(PROJECT, [3, 7, 30], NOW.getTime());
  assert.deepEqual(
    [...found.counts.entries()],
    [
      [3, 1],
      [7, 2],
      [30, 4],
    ],
  );
  assert.ok(found.earliest);
  const none = await countCapturedSearchesPerWindow(QUIET, [7], NOW.getTime());
  assert.deepEqual([...none.counts.entries()], [[7, 0]]);
  assert.equal(none.earliest, null);
});

test("the projects with captured searches", async () => {
  const projects = (await listSearchTelemetryProjects(WINDOW, db)).sort();
  assert.deepEqual(projects, [PROJECT, OTHER].sort());
});

test("a window's searches as selections, with their tool hits", async () => {
  const all = await loadSearchSelections(PROJECT, WINDOW, db);
  assert.equal(all.selections.length, 3);
  assert.deepEqual(all.selections[0]?.arms[0]?.resultIds, ["refund_order", "get_order"]);
  const capped = await loadSearchSelections(PROJECT, WINDOW, db, 2);
  assert.equal(capped.diagnostics.truncated, true);
});

test("the tool each search led to", async () => {
  const invoked = [
    ...(await loadInvokedToolsBySearchId(PROJECT, ["s-1", "s-2", "s-9"], WINDOW)).entries(),
  ];
  assert.deepEqual(invoked.sort(), [
    ["s-1", "refund_order"],
    ["s-2", "get_order"],
  ]);
});

test("the retrieval stages the searches reported", async () => {
  const observed = await observeRetrieval(PROJECT, WINDOW);
  assert.deepEqual(observed, { stages: ["bm25", "dense"], topK: 8, samples: 2 });
});

/**
 * PROJECT: three searches with text in the window (one with hits, two with search ids), one
 * without text, one before the window, and invocations: the first one after s-1 wins, s-2's is
 * an hour after the window's end. OTHER: one search in the window. QUIET: none.
 */
async function seed(): Promise<void> {
  const id = (n: number) => `44444444-4444-4444-8444-4444444444${String(n).padStart(2, "0")}`;
  const event = (
    n: number,
    projectId: string,
    type: string,
    at: string,
    fields: Partial<BuildableTraceEvent> = {},
  ): BuildableTraceEvent => ({
    id: id(n),
    projectId,
    type,
    clientEventId: `c${n}`,
    occurredAt: new Date(at),
    receivedAt: new Date(at),
    payload: {},
    ingestSource: "runtime",
    ...fields,
  });
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Org', 'org');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'A', 'a'), ('${OTHER}', '${ORG}', 'B', 'b'), ('${QUIET}', '${ORG}', 'C', 'c');
  `);
  await seedTraceEvents([
    {
      ...event(1, PROJECT, "search", "2026-10-21T10:00:00.123456Z", {
        query: "refund my order",
        topK: 5,
        payload: { stages: ["bm25", "dense"] },
      }),
      hits: [
        { rank: 1, targetType: "tool", targetId: "get_order", score: 0.5 },
        { rank: 0, targetType: "tool", targetId: "refund_order", score: 0.9 },
        { rank: 2, targetType: "skill", targetId: "refunds", score: 0.2 },
      ],
    },
    event(2, PROJECT, "search", "2026-10-26T10:00:00Z", {
      query: "where is my order",
      searchId: "s-1",
      payload: { stages: "bm25 -> dense" },
    }),
    event(3, PROJECT, "search", "2026-10-29T10:00:00Z", {
      query: "cancel",
      searchId: "s-2",
      topK: 8,
    }),
    event(4, PROJECT, "search", "2026-10-27T10:00:00Z"),
    event(5, PROJECT, "search", "2026-10-05T10:00:00Z", { query: "old" }),
    event(6, PROJECT, "invoke_start", "2026-10-26T10:00:05Z", {
      searchId: "s-1",
      toolId: "refund_order",
    }),
    event(7, PROJECT, "invoke_end", "2026-10-26T10:00:09Z", {
      searchId: "s-1",
      toolId: "get_order",
    }),
    event(8, PROJECT, "invoke_start", "2026-10-30T00:30:00Z", {
      searchId: "s-2",
      toolId: "get_order",
    }),
    event(9, PROJECT, "invoke_start", "2026-10-30T02:00:00Z", { searchId: "s-9", toolId: "late" }),
    event(10, OTHER, "search", "2026-10-22T10:00:00Z", { query: "other" }),
  ]);
}

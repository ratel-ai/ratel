import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ClickHouseClient } from "@clickhouse/client";
import { drizzle } from "drizzle-orm/pglite";
import { logsReader, spansReader } from "@/lib/ingest/otlp/clickhouse-write";
import { insertOtelLogs, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelLog, NewOtelSpan } from "@/lib/ingest/otlp/schema";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { ID_INDEX_UNDER_FINAL, storedClickHouseKeys, writeVersion } from "./only";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";
import { deleteClickHouseRows } from "./write";

/**
 * The check "is this span already stored?" of `insertOtelSpans` (RTL-2448). `id` is not in the
 * sorting key of `spans`; its bloom-filter index finds the granules of a few ids, but `FINAL` in
 * exact mode adds every granule of the project back. The check turns exact mode off for its read
 * ({@link ID_INDEX_UNDER_FINAL}). These tests run in a project of 1 M spans in several parts, with
 * merges stopped: the check reads a small part of the granules, and it gives the answer of the
 * exact read for a span with several versions, a deleted span, a moved span and an unknown one.
 * Against `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 *
 * Exact mode adds the granules whose sorting-key range meets the range of a granule the index
 * found. A stored batch is a small part of one granule, and its range is as wide as its spans are
 * apart: {@link WIDE_BATCH} has a span on the first day of the project and one on the last, as a
 * late span or a long trace gives, so its range meets every granule.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const FILLER_PARTS = 4;
const FILLER_ROWS_PER_PART = 250_000;

/** One stored batch: a span on the first day of the filler rows and one on the last. */
const WIDE_BATCH = [
  span(50, "0".repeat(32), { startedAt: new Date(Date.UTC(2026, 10, 1, 0, 0, 0)) }),
  span(51, "f".repeat(32), { startedAt: new Date(Date.UTC(2026, 10, 20, 23, 59, 59)) }),
];

type Db = ReturnType<typeof getDb>;

let ch: TestClickHouse;
let db: Db;
let restore: () => Promise<void>;
const skip = CLICKHOUSE_SKIP;

before(async () => {
  if (skip) return;
  ch = await createTestClickHouse();
  restore = await setClickHouseForWrites(ch.settings);
  const pg = await createMigratedPGlite();
  await pg.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  db = drizzle(pg, { schema }) as unknown as Db;
  // Each version of a test span stays in the part its write made.
  await ch.client.command({ query: "SYSTEM STOP MERGES spans" });
  // The other spans of the project: 20 days of one month, their ids in no order of the sorting key.
  for (let part = 0; part < FILLER_PARTS; part += 1) {
    await ch.client.command({
      query: `INSERT INTO spans (project_id, trace_id, span_id, id, name, span_class,
          started_at, ended_at, received_at, version)
        SELECT {projectId:String}, lower(hex(sipHash128(number, {part:UInt32}))),
          lower(hex(sipHash64(number, {part:UInt32}))), toString(generateUUIDv4()), 'filler',
          'other', toDateTime64('2026-11-01 00:00:00', 6, 'UTC') + toIntervalSecond(number % 1728000) AS at,
          at, at, 1
        FROM numbers(${FILLER_ROWS_PER_PART})`,
      query_params: { projectId: P, part },
    });
  }
  assert.deepEqual(await insertOtelSpans(P, WIDE_BATCH, db), { accepted: 2 });
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
});

test("the check reads a small part of the project's granules, and all of them in exact mode", {
  skip,
}, async () => {
  const ids = WIDE_BATCH.map((row) => row.id);
  const seen: QueryCall[] = [];
  const stored = await storedClickHouseKeys(
    recording(ch.client, seen),
    "spans",
    spansReader.keyExpr,
    P,
    [...ids, uuid(999)],
    ID_INDEX_UNDER_FINAL,
  );
  assert.deepEqual([...stored].sort(), [...ids].sort());
  assert.equal(seen.length, 1);
  const [call] = seen;

  const withIndex = await granulesRead(call);
  // Without the setting the same read is in exact mode, the default of the server.
  const exact = await granulesRead({ ...call, clickhouse_settings: undefined });
  assert.ok(exact.total >= 100, `the project has ${exact.total} granules`);
  assert.ok(
    exact.read >= exact.total * 0.9,
    `exact mode reads ${exact.read} of ${exact.total} granules`,
  );
  assert.ok(
    withIndex.read <= exact.total / 10,
    `the check reads ${withIndex.read} of ${exact.total} granules`,
  );
});

test("storing spans sends the check without exact mode and reads few rows; logs do not", {
  skip,
}, async () => {
  // The batch arrives again, with a new span.
  const stored = await insertOtelSpans(P, [...WIDE_BATCH, span(1, "a".repeat(32))], db);
  assert.deepEqual(stored, { accepted: 1 });
  await insertOtelLogs(P, [log(1)], db);

  const spansCheck = await lastCheck("spans");
  assert.equal(spansCheck.exact_mode, "0");
  const total = FILLER_PARTS * FILLER_ROWS_PER_PART;
  assert.ok(
    Number(spansCheck.read_rows) <= total / 10,
    `the check read ${spansCheck.read_rows} of ${total} rows`,
  );
  const logsCheck = await lastCheck("logs");
  assert.equal(logsCheck.exact_mode, "", "the check on logs keeps the server's default");
});

test("a span with several versions in different parts is stored", { skip }, async () => {
  const row = span(2, "b".repeat(32));
  assert.deepEqual(await insertOtelSpans(P, [row], db), { accepted: 1 });
  for (const model of ["gpt-5", "gpt-5.5"]) {
    const rewrite = await insertOtelSpans(P, [{ ...row, model }], db, { onConflict: "update" });
    assert.deepEqual(rewrite, { accepted: 0, updated: 1 });
  }
  assert.ok((await partsOf(row.id)) >= 3, "each version is in a part of its own");
  await assertSameAnswer([row.id], [row.id]);
  assert.deepEqual(await insertOtelSpans(P, [row], db), { accepted: 0 });
  assert.equal(await liveRows(row.id), 1);
});

test("a deleted span is not stored, and is stored again by the next write", { skip }, async () => {
  const row = span(3, "c".repeat(32));
  assert.deepEqual(await insertOtelSpans(P, [row], db), { accepted: 1 });
  await deleteClickHouseRows(ch.client, "spans", P, "id", [row.id], writeVersion());
  assert.ok((await partsOf(row.id)) >= 2, "the delete row is in a part of its own");
  await assertSameAnswer([row.id], []);
  assert.deepEqual(await insertOtelSpans(P, [row], db), { accepted: 1 });
  await assertSameAnswer([row.id], [row.id]);
  assert.deepEqual(await insertOtelSpans(P, [row], db), { accepted: 0 });
  assert.equal(await liveRows(row.id), 1);
});

test("a span whose start moved to another day is stored once", { skip }, async () => {
  const row = span(4, "d".repeat(32));
  assert.deepEqual(await insertOtelSpans(P, [row], db), { accepted: 1 });
  const moved = { ...row, startedAt: new Date(Date.UTC(2026, 10, 9, 9)) };
  assert.deepEqual(await insertOtelSpans(P, [moved], db, { onConflict: "update" }), {
    accepted: 0,
    updated: 1,
  });
  // The first row, its delete row under the old day, and the row under the new day.
  assert.equal(await versionsOf(row.id), 3);
  await assertSameAnswer([row.id], [row.id]);
  assert.deepEqual(await insertOtelSpans(P, [row], db), { accepted: 0 });
  assert.deepEqual(await insertOtelSpans(P, [moved], db), { accepted: 0 });
  assert.equal(await liveRows(row.id), 1);

  // Deleted under both days, it is not stored.
  await deleteClickHouseRows(ch.client, "spans", P, "id", [row.id], writeVersion());
  await assertSameAnswer([row.id], []);
});

test("a span that is not stored is accepted, among stored ones", { skip }, async () => {
  const known = span(5, "e".repeat(32));
  const unknown = span(6, "e".repeat(32));
  await assertSameAnswer([unknown.id], []);
  assert.deepEqual(await insertOtelSpans(P, [known], db), { accepted: 1 });
  await assertSameAnswer([known.id, unknown.id], [known.id]);
  assert.deepEqual(await insertOtelSpans(P, [known, unknown], db, { countByTrace: true }), {
    accepted: 1,
    acceptedByTrace: new Map([[unknown.traceId, 1]]),
  });
  await assertSameAnswer([known.id, unknown.id], [known.id, unknown.id]);
});

// --- helpers -------------------------------------------------------------------------------------

type QueryCall = Parameters<ClickHouseClient["query"]>[0];

/** The client, with each query it is given kept in `seen`. */
function recording(client: ClickHouseClient, seen: QueryCall[]): ClickHouseClient {
  return new Proxy(client, {
    get(target, property, receiver) {
      if (property !== "query") return Reflect.get(target, property, receiver);
      return (call: QueryCall) => {
        seen.push(call);
        return target.query(call);
      };
    },
  });
}

/** The granules that a read selects, and those of the project's parts: `EXPLAIN indexes = 1`. */
async function granulesRead(call: QueryCall): Promise<{ read: number; total: number }> {
  const result = await ch.client.query({
    ...call,
    query: `EXPLAIN indexes = 1 ${call.query}`,
    format: "JSONEachRow",
  });
  const lines = (await result.json<{ explain: string }>()).map((row) => row.explain);
  // One `Granules: selected/all` line per index step, in the order they apply: the last is read.
  const steps = lines.flatMap((line) => {
    const match = /Granules: (\d+)\/(\d+)/.exec(line);
    return match ? [{ read: Number(match[1]), total: Number(match[2]) }] : [];
  });
  const last = steps.at(-1);
  assert.ok(last, `no granule counts in:\n${lines.join("\n")}`);
  return { read: last.read, total: Math.max(...steps.map((step) => step.total)) };
}

/** The last stored-key check of a table that this database ran, from the server's query log. */
async function lastCheck(table: string): Promise<{ exact_mode: string; read_rows: string }> {
  await ch.client.command({ query: "SYSTEM FLUSH LOGS" });
  const rows = await rowsOf<{ exact_mode: string; read_rows: string }>(
    `SELECT Settings['use_skip_indexes_if_final_exact_mode'] AS exact_mode, read_rows
      FROM system.query_log
      WHERE current_database = currentDatabase() AND type = 'QueryFinish'
        AND query LIKE {start:String}
      ORDER BY event_time_microseconds DESC LIMIT 1`,
    { start: `SELECT DISTINCT toString(id) AS k FROM ${table} FINAL%` },
  );
  assert.equal(rows.length, 1, `no stored-key check of ${table} in the query log`);
  return rows[0];
}

/** The check answers `expected`, and the read in exact mode (before RTL-2448) answers the same. */
async function assertSameAnswer(ids: string[], expected: string[]): Promise<void> {
  const exact = await storedClickHouseKeys(ch.client, "spans", spansReader.keyExpr, P, ids);
  const check = await storedClickHouseKeys(
    ch.client,
    "spans",
    spansReader.keyExpr,
    P,
    ids,
    ID_INDEX_UNDER_FINAL,
  );
  assert.deepEqual([...check].sort(), [...expected].sort());
  assert.deepEqual([...check].sort(), [...exact].sort());
}

async function partsOf(id: string): Promise<number> {
  const [row] = await rowsOf<{ n: number }>(
    "SELECT toInt32(uniqExact(_part)) AS n FROM spans WHERE id = {id:String}",
    { id },
  );
  return row.n;
}

async function versionsOf(id: string): Promise<number> {
  const [row] = await rowsOf<{ n: number }>(
    "SELECT toInt32(count()) AS n FROM spans WHERE id = {id:String}",
    { id },
  );
  return row.n;
}

async function liveRows(id: string): Promise<number> {
  const [row] = await rowsOf<{ n: number }>(
    "SELECT toInt32(count()) AS n FROM spans FINAL WHERE id = {id:String} AND is_deleted = 0",
    { id },
  );
  return row.n;
}

async function rowsOf<T>(query: string, query_params: Record<string, unknown> = {}): Promise<T[]> {
  const result = await ch.client.query({ query, query_params, format: "JSONEachRow" });
  return result.json<T>();
}

function span(n: number, trace: string, overrides: Partial<NewOtelSpan> = {}): NewOtelSpan {
  const startedAt = new Date(Date.UTC(2026, 10, 5, 10, 0, n, 123));
  return {
    id: uuid(n),
    projectId: P,
    receivedAt: new Date(Date.UTC(2026, 10, 5, 10, 0, n)),
    traceId: trace,
    spanId: n.toString(16).padStart(16, "0"),
    parentSpanId: null,
    name: "agent.run",
    kind: 1,
    spanClass: "other",
    startedAt,
    endedAt: new Date(startedAt.getTime() + 100),
    durationMs: 100,
    statusCode: 1,
    attributes: { "app.name": "demo" },
    ...overrides,
  };
}

function log(n: number): NewOtelLog {
  return {
    id: uuid(100 + n),
    projectId: P,
    receivedAt: new Date(Date.UTC(2026, 10, 5, 10, 1, n)),
    occurredAt: new Date(Date.UTC(2026, 10, 5, 10, 0, n)),
    eventName: "experiment.selected",
    traceId: null,
    attributes: { arm: "b", n },
  };
}

function uuid(value: number): string {
  return `00000000-0000-8000-8000-${value.toString(16).padStart(12, "0")}`;
}

// The logs keep their reader: imported so that its table is registered.
void logsReader;

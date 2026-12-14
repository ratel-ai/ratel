import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
import {
  buildToolCallRow,
  buildTraceEventHitRows,
  buildTraceEventRow,
  toolCallsReader,
  traceEventHitsReader,
  traceEventsReader,
} from "@/lib/ingest/trace-events/clickhouse-write";
import { consolidateTraceEvents } from "@/lib/ingest/trace-events/consolidate";
import type { ParsedHit, ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import { traceEventHits, traceEvents } from "@/lib/ingest/trace-events/schema";
import { ClickHouseOnlyWriteError } from "@/lib/platform/clickhouse/only";
import { deleteExpired } from "@/lib/platform/clickhouse/reconcile";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "@/lib/platform/clickhouse/test-support";
import {
  type CopyRow,
  insertClickHouseRows,
  selectRows,
  type TableReader,
  writeClickHouse,
} from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";

/**
 * RTL-2269, `telemetry.clickhouse.only` for trace events: the builders of `trace_events`,
 * `trace_event_hits` and `tool_calls` make the rows of the read-back; with the setting on the
 * consolidation leaves Postgres without events or hits and ClickHouse with the rows the dual write
 * gives, a batch sent twice is stored once, and a failed ClickHouse call fails the batch, so the
 * counters of Postgres roll back. Against `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const TABLES = ["trace_events", "trace_event_hits", "tool_calls"] as const;

type Db = ReturnType<typeof getDb>;

let ch: TestClickHouse;
let restore: () => Promise<void>;
const skip = CLICKHOUSE_SKIP;

before(async () => {
  if (skip) return;
  ch = await createTestClickHouse();
  restore = await setClickHouseForWrites(ch.settings);
});

after(async () => {
  if (skip) return;
  setOnly(false);
  await restore();
  await ch.drop();
});

function setOnly(on: boolean): void {
  if (on) process.env.CLICKHOUSE_ONLY = "1";
  else delete process.env.CLICKHOUSE_ONLY;
  resetConfigForTests();
}

async function withOnly<T>(on: boolean, work: () => Promise<T>): Promise<T> {
  setOnly(on);
  try {
    return await work();
  } finally {
    setOnly(false);
  }
}

test("each builder makes the ClickHouse row the read-back of the stored Postgres row makes", {
  skip,
}, async () => {
  const db = await setup();
  await consolidateTraceEvents(
    P,
    [
      event("s1", "search", {
        query: "weather in rome",
        topK: 5,
        hitCount: 2,
        endUserId: "u-1",
        hits: [hit(0, "get_weather", 0.91), hit(1, "search_web", null)],
        payload: { query: "weather in rome", b: { nested: [1, "x"] }, "app.name": "é" },
      }),
      event("c1", "invoke_end", {
        toolId: "get_weather",
        tookMs: 120,
        server: "weather",
        costUsd: 0.0012345,
        inputTokens: 10,
        outputTokens: 3,
        environment: "prod",
        traceId: "t1",
        spanId: "s-1",
      }),
      event("c2", "invoke_error", {
        toolId: "search_web",
        errorMessage: "timeout",
        ingestSource: "otlp",
      }),
      event("m1", "turn_start", { occurredAt: null as unknown as Date }),
    ],
    db,
  );
  // Drizzle's Date has milliseconds; Postgres's now() has microseconds.
  await db.execute(
    sql`update trace_events set received_at = date_trunc('milliseconds', received_at)`,
  );
  const rows = await db.select().from(traceEvents);
  const hits = await db.select().from(traceEventHits);
  const ids = rows.map((row) => row.id);
  const version = 1_000_000;
  const receivedAt = new Date();

  await assertParity(db, traceEventsReader, ids, () =>
    rows.map((row) => buildTraceEventRow(row, version, receivedAt)),
  );
  await assertParity(db, traceEventHitsReader, ids, () =>
    rows.flatMap((row) =>
      buildTraceEventHitRows(
        row,
        hits.filter((h) => h.traceEventId === row.id),
        version,
        receivedAt,
      ),
    ),
  );
  await assertParity(db, toolCallsReader, ids, () =>
    rows.flatMap((row) => buildToolCallRow(row, version, receivedAt) ?? []),
  );
});

test("with the setting on, a consolidation that replaces events gives the rows of the dual write and none in Postgres", {
  skip,
}, async () => {
  const runs: { accepted: number[]; rows: Record<string, unknown[]> }[] = [];
  for (const only of [false, true]) {
    const db = await setup();
    const accepted = await withOnly(only, async () => {
      const out: number[] = [];
      for (const batch of [otlpBatch(), runtimeBatch(), runtimeBatch(), otlpBatch()]) {
        out.push((await consolidateTraceEvents(P, batch, db)).accepted);
      }
      return out;
    });
    if (only) {
      for (const table of ["trace_events", "trace_event_hits"]) {
        const [row] = await selectRows<{ n: number }>(
          db,
          sql.raw(`select count(*)::int as n from ${table}`),
        );
        assert.equal(row?.n, 0, `${table} has no Postgres row`);
      }
    }
    runs.push({ accepted, rows: await snapshot() });
  }
  const [off, on] = runs;
  // The same events stored and counted; the batch sent again stores nothing.
  assert.deepEqual(off?.accepted, [4, 4, 0, 0]);
  assert.deepEqual(on?.accepted, off?.accepted);
  assert.deepEqual(on?.rows, off?.rows);
  // The replaced OTLP events are gone, the rewritten one keeps its stored hits.
  assert.equal(off?.rows.trace_events?.length, 5);
  assert.equal(off?.rows.tool_calls?.length, 1);
  assert.deepEqual(
    (off?.rows.trace_event_hits ?? [])
      .map((row) => (row as { target_id: string }).target_id)
      .sort(),
    ["kept-0", "new-2", "old-0", "old-1"],
  );
});

test("with the setting on, a read-back of the trace events throws", { skip }, async () => {
  const db = await setup();
  await withOnly(true, () =>
    assert.rejects(
      writeClickHouse(db, traceEventsReader, [{ projectId: P, key: P }]),
      /CLICKHOUSE_ONLY: trace_events has no Postgres rows/,
    ),
  );
});

test("with the setting on and ClickHouse stopped, the batch fails and leaves no count; tried again, it is stored once", {
  skip,
}, async () => {
  const db = await setup();
  const batch = [event("c1", "invoke_end", { toolId: "get_weather", tookMs: 50 })];
  await withOnly(true, async () => {
    const back = await setClickHouseForWrites(ch.settings, "http://127.0.0.1:9");
    try {
      await assert.rejects(
        consolidateTraceEvents(P, batch, db),
        (error) => error instanceof ClickHouseOnlyWriteError,
      );
    } finally {
      await back();
    }
    assert.deepEqual(await counters(db), [], "the counters rolled back");
    assert.equal((await consolidateTraceEvents(P, batch, db)).accepted, 1);
    assert.equal((await consolidateTraceEvents(P, batch, db)).accepted, 0);
  });
  assert.deepEqual(await counters(db), [{ tool_id: "get_weather", calls: 1 }]);
  assert.equal(await chCount("trace_events"), 1);
  assert.equal(await chCount("tool_calls"), 1);
});

test("with the setting on, the retention delete of trace events and their hits still runs", {
  skip,
}, async () => {
  const db = await setup();
  await withOnly(true, () =>
    consolidateTraceEvents(
      P,
      [
        event("s1", "search", { hits: [hit(0, "a", 1)] }),
        event("c1", "invoke_end", { toolId: "a" }),
      ],
      db,
    ),
  );
  // Received long ago: the retention of the SDK's events goes by receipt time.
  const old = "2020-01-01 00:00:00.000000";
  for (const table of ["trace_events", "trace_event_hits", "tool_calls"]) {
    await ch.client.command({
      query: `ALTER TABLE ${table} UPDATE received_at = toDateTime64('${old}', 6, 'UTC') WHERE 1`,
      clickhouse_settings: { mutations_sync: "2" },
    });
  }
  await withOnly(true, () => deleteExpired(ch.client, db));
  assert.equal(await chCount("trace_events"), 0);
  assert.equal(await chCount("trace_event_hits"), 0);
  assert.equal(await chCount("tool_calls"), 0);
});

// --- the batches -------------------------------------------------------------------------------------

/** OTLP events: a search and a call that the SDK replaces by event id, one it rewrites in place. */
function otlpBatch(): ParsedTraceEvent[] {
  const otlp = { ingestSource: "otlp" as const, sourceId: null };
  return [
    event("o-search", "search", {
      ...otlp,
      eventId: "e-search",
      hits: [hit(0, "gone-0", 0.5)],
    }),
    event("o-call", "invoke_end", { ...otlp, eventId: "e-call", toolId: "get_weather" }),
    event("o-shared", "search", {
      ...otlp,
      eventId: "e-o-shared",
      hits: [hit(0, "old-0", 0.9), hit(1, "old-1", 0.8)],
    }),
    event("o-plain", "turn_start", { ...otlp, eventId: "e-plain" }),
  ];
}

/** SDK events: two replace OTLP events by event id, one rewrites the OTLP event of its id. */
function runtimeBatch(): ParsedTraceEvent[] {
  return [
    event("r-search", "search", { eventId: "e-search", hits: [hit(0, "kept-0", 0.7)] }),
    event("r-call", "invoke_error", {
      eventId: "e-call",
      toolId: "get_weather",
      errorMessage: "boom",
    }),
    event("o-shared", "search", {
      eventId: "e-r-shared",
      hits: [hit(0, "new-0", 0.1), hit(1, "new-1", 0.2), hit(2, "new-2", 0.3)],
    }),
    event("r-plain", "turn_end", { eventId: "e-r-plain" }),
  ];
}

function hit(rank: number, targetId: string, score: number | null): ParsedHit {
  return { rank, targetType: "tool", targetId, score } as ParsedHit;
}

function event(
  clientEventId: string,
  type: string,
  overrides: Partial<ParsedTraceEvent> = {},
): ParsedTraceEvent {
  return {
    ingestSource: "runtime",
    clientEventId,
    eventId: clientEventId,
    sourceId: "worker-a",
    invocationId: null,
    traceId: "t1",
    spanId: null,
    turnId: null,
    type,
    schemaVersion: 2,
    sessionId: "session-1",
    occurredAt: new Date(Date.UTC(2026, 11, 1, 10, 0, 0, 250)),
    toolId: null,
    skillId: null,
    query: null,
    origin: null,
    tookMs: null,
    errorMessage: null,
    topK: null,
    hitCount: null,
    server: null,
    searchId: null,
    correlationId: null,
    catalogVersion: null,
    harness: null,
    environment: null,
    endUserId: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    payload: { n: 1 },
    hits: [],
    ...overrides,
  } as ParsedTraceEvent;
}

// --- helpers -----------------------------------------------------------------------------------------

/** The read-back row and the built row of the same keys give the same ClickHouse rows. */
async function assertParity(
  db: Db,
  reader: TableReader,
  keys: string[],
  build: () => CopyRow[],
): Promise<void> {
  const readBack = await reader.read(db, P, keys, 1_000_000);
  const built = build();
  assert.ok(readBack.length > 0, `${reader.table}: Postgres holds rows`);
  assert.equal(built.length, readBack.length, `${reader.table}: as many rows`);
  const columns = (rows: CopyRow[]) => rows.map((row) => Object.keys(row).sort());
  assert.deepEqual(columns(built), columns(readBack), `${reader.table}: the read-back's columns`);
  const stored = async (rows: CopyRow[]) => {
    await ch.client.command({ query: `TRUNCATE TABLE ${reader.table}` });
    await insertClickHouseRows(ch.client, reader.table, rows);
    return chRowsOf(`SELECT * FROM ${reader.table} ORDER BY ALL`);
  };
  assert.deepEqual(await stored(built), await stored(readBack), `${reader.table}: same rows`);
  await ch.client.command({ query: `TRUNCATE TABLE ${reader.table}` });
}

/** The live rows of the three tables, without what differs by write (version, receipt, hit ids). */
async function snapshot(): Promise<Record<string, unknown[]>> {
  return {
    trace_events: await chRowsOf(
      "SELECT * EXCEPT (version, received_at) FROM trace_events FINAL ORDER BY id",
    ),
    trace_event_hits: await chRowsOf(
      `SELECT h.* EXCEPT (version, received_at, id) FROM trace_event_hits AS h FINAL
        ORDER BY h.ingest_source, h.trace_event_id, h.rank`,
    ),
    tool_calls: await chRowsOf(
      "SELECT * EXCEPT (version, received_at) FROM tool_calls FINAL ORDER BY id",
    ),
  };
}

async function counters(db: Db): Promise<{ tool_id: string; calls: number }[]> {
  return selectRows(db, sql`select tool_id, calls from tool_usage_counters order by tool_id`);
}

async function chCount(table: string, final = true): Promise<number> {
  const [row] = await chRowsOf(`SELECT count() AS n FROM ${table}${final ? " FINAL" : ""}`);
  return Number(row?.n ?? 0);
}

async function chRowsOf(query: string): Promise<Record<string, unknown>[]> {
  const result = await ch.client.query({ query, format: "JSONEachRow" });
  return result.json();
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  for (const table of TABLES) await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  return drizzle(client, { schema }) as unknown as Db;
}

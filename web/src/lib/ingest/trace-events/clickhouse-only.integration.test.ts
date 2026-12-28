import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { together } from "@/lib/ingest/trace-events/clickhouse-only";
import { consolidateTraceEvents } from "@/lib/ingest/trace-events/consolidate";
import type { ParsedHit, ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import { ClickHouseOnlyWriteError } from "@/lib/platform/clickhouse/only";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "@/lib/platform/clickhouse/test-support";
import { deleteExpired } from "@/lib/platform/clickhouse/upkeep";
import { selectRows } from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";

/**
 * RTL-2269, the trace events in ClickHouse alone: a consolidation that replaces events leaves the
 * rows it should, a batch sent twice is stored once, a failed ClickHouse call fails the batch so the
 * counters of Postgres roll back, a batch killed at its commit is stored and counted once when it is
 * tried again (`trace_event_commits`), and the retention deletes the events. Against
 * `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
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
  await restore();
  await ch.drop();
});

test("a consolidation that replaces events leaves the SDK's rows, and a batch sent again stores nothing", {
  skip,
}, async () => {
  const { db } = await setup();
  const accepted: number[] = [];
  for (const batch of [otlpBatch(), runtimeBatch(), runtimeBatch(), otlpBatch()]) {
    accepted.push((await consolidateTraceEvents(P, batch, db)).accepted);
  }
  assert.deepEqual(accepted, [4, 4, 0, 0]);
  const rows = await snapshot();
  // The replaced OTLP events are gone, the rewritten one keeps its stored hits.
  assert.equal(rows.trace_events?.length, 5);
  assert.equal(rows.tool_calls?.length, 1);
  assert.deepEqual(
    (rows.trace_event_hits ?? []).map((row) => (row as { target_id: string }).target_id).sort(),
    ["kept-0", "new-2", "old-0", "old-1"],
  );
});

test("with ClickHouse stopped, the batch fails and leaves no count; tried again, it is stored once", {
  skip,
}, async () => {
  const { db } = await setup();
  const batch = [event("c1", "invoke_end", { toolId: "get_weather", tookMs: 50 })];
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
  assert.deepEqual(await counters(db), [{ tool_id: "get_weather", calls: 1 }]);
  assert.equal(await chCount("trace_events"), 1);
  assert.equal(await chCount("tool_calls"), 1);
});

test("a batch killed at its commit, after ClickHouse holds its events, is stored and counted once when tried again", {
  skip,
}, async () => {
  const { client, db } = await setup();
  const batch = [
    event("c1", "invoke_end", { toolId: "get_weather", tookMs: 50 }),
    event("x1", "experiment_drop", { eventId: "exp-1", payload: { reason: "late" } }),
  ];
  const killed = new Error("killed at the commit");
  await assert.rejects(consolidateTraceEvents(P, batch, killedAtCommit(client, killed)), killed);
  // The events are in ClickHouse; the transaction that counted them is gone.
  assert.equal(await chCount("trace_events"), 2);
  assert.deepEqual(await counters(db), []);
  assert.equal(await chCount("logs"), 0, "the experiment log waits for the commit");

  assert.equal((await consolidateTraceEvents(P, batch, db)).accepted, 2);
  assert.deepEqual(await counters(db), [{ tool_id: "get_weather", calls: 1 }]);
  assert.equal(await chCount("logs"), 1);
  // A third delivery finds them committed.
  assert.equal((await consolidateTraceEvents(P, batch, db)).accepted, 0);
  assert.deepEqual(await counters(db), [{ tool_id: "get_weather", calls: 1 }]);
  assert.equal(await chCount("trace_events"), 2);
});

test("the retention delete of trace events and their hits runs in ClickHouse", {
  skip,
}, async () => {
  const { db } = await setup();
  await consolidateTraceEvents(
    P,
    [event("s1", "search", { hits: [hit(0, "a", 1)] }), event("c1", "invoke_end", { toolId: "a" })],
    db,
  );
  // Received long ago: the retention of the SDK's events goes by receipt time.
  const old = "2020-01-01 00:00:00.000000";
  for (const table of TABLES) {
    await ch.client.command({
      query: `ALTER TABLE ${table} UPDATE received_at = toDateTime64('${old}', 6, 'UTC') WHERE 1`,
      clickhouse_settings: { mutations_sync: "2" },
    });
  }
  await deleteExpired(ch.client, db);
  assert.equal(await chCount("trace_events"), 0);
  assert.equal(await chCount("trace_event_hits"), 0);
  assert.equal(await chCount("tool_calls"), 0);
});

test("calls run together start at the same time, and a failure waits for the others to end", async () => {
  const log: string[] = [];
  const call = (name: string, ms: number, error?: Error) => async () => {
    log.push(`${name} starts`);
    await new Promise((resolve) => setTimeout(resolve, ms));
    log.push(`${name} ends`);
    if (error) throw error;
    return name;
  };
  assert.deepEqual(await together([call("a", 20), call("b", 1)]), ["a", "b"]);
  assert.deepEqual(log, ["a starts", "b starts", "b ends", "a ends"]);

  log.length = 0;
  const failed = new Error("the fast call failed");
  await assert.rejects(together([call("slow", 20), call("fast", 1, failed)]), failed);
  assert.deepEqual(log, ["slow starts", "fast starts", "fast ends", "slow ends"]);
});

test("a batch whose hits are not written writes no events, and tried again it is stored once", {
  skip,
}, async () => {
  const { db } = await setup();
  const batch = [
    event("s1", "search", { hits: [hit(0, "a", 1)] }),
    event("c1", "invoke_end", { toolId: "a" }),
  ];
  // The hits table is away: its write fails while the tool calls are written beside it.
  await ch.client.command({ query: "RENAME TABLE trace_event_hits TO trace_event_hits_away" });
  try {
    await assert.rejects(
      consolidateTraceEvents(P, batch, db),
      (error) => error instanceof ClickHouseOnlyWriteError && error.table === "trace_event_hits",
    );
  } finally {
    await ch.client.command({ query: "RENAME TABLE trace_event_hits_away TO trace_event_hits" });
  }
  assert.equal(await chCount("trace_events"), 0, "the events come after their hits");
  assert.deepEqual(await counters(db), [], "the counters rolled back");

  assert.equal((await consolidateTraceEvents(P, batch, db)).accepted, 2);
  assert.equal(await chCount("trace_events"), 2);
  assert.equal(await chCount("trace_event_hits"), 1);
  assert.equal(await chCount("tool_calls"), 1);
  assert.deepEqual(await counters(db), [{ tool_id: "a", calls: 1 }]);
});

/** The database of a process that dies at the commit of its transaction: the work rolls back. */
function killedAtCommit(client: PGlite, error: Error): Db {
  const dying = new Proxy(client, {
    get(object, name) {
      const value = Reflect.get(object, name);
      if (name === "transaction")
        return (run: (tx: unknown) => Promise<unknown>) =>
          object.transaction(async (tx) => {
            await run(tx);
            throw error;
          });
      return typeof value === "function" ? value.bind(object) : value;
    },
  });
  return drizzle(dying, { schema }) as unknown as Db;
}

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

async function setup(): Promise<{ client: PGlite; db: Db }> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  for (const table of [...TABLES, "logs"])
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  return { client, db: drizzle(client, { schema }) as unknown as Db };
}

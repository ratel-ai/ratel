import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { PgDialect } from "drizzle-orm/pg-core";
import { Client, Pool } from "pg";
import { EVENT_LOCK_BUCKETS, eventLockKeys } from "@/lib/ingest/trace-events/clickhouse-only";
import { consolidateTraceEvents, traceEventLockKeys } from "@/lib/ingest/trace-events/consolidate";
import type { ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import { chTestRows, clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import type { getDb } from "@/lib/platform/db/client";
import { runMigrations } from "@/lib/platform/db/migrate";
import * as schema from "@/lib/platform/db/tables";

/**
 * Two batches with the same events of one project, stored at the same time (a Kafka worker and a
 * lane worker, ADR-0010): with the events in ClickHouse alone (ADR-0025) no unique key of Postgres
 * stops the second one, so the batches of a project take turns. The second one finds the first one's
 * events and stores and counts nothing. Two connections, which PGlite does not have: with
 * TEST_POSTGRES_URL (a server where a database may be created) this runs on a database of its own;
 * the events are in the test process's ClickHouse.
 */
const server = process.env.TEST_POSTGRES_URL;
const DATABASE = `ratel_consolidate_race_${process.pid}`;
const PROJECT = "11111111-1111-4111-8111-111111111111";
const needsServer = { skip: server ? false : "TEST_POSTGRES_URL is not set" };

type Db = ReturnType<typeof getDb>;
let pool: Pool;

before(async () => {
  if (!server) return;
  await asAdmin(`create database ${DATABASE}`);
  const url = new URL(server);
  url.pathname = `/${DATABASE}`;
  await runMigrations({ url: url.href, sslMode: "disable" });
  pool = new Pool({ connectionString: url.href, max: 6 });
  await pool.query(
    `insert into projects (id, organization_id, name, slug) values ($1, $1, 'Agent', 'agent')`,
    [PROJECT],
  );
});

after(async () => {
  if (!server) return;
  // `end()` resolves before the sockets close, so the forced drop can still reach one of them.
  pool.on("error", () => undefined);
  await pool.end();
  await asAdmin(`drop database ${DATABASE} with (force)`);
});

async function asAdmin(statement: string): Promise<void> {
  const client = new Client({ connectionString: server });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

const dialect = new PgDialect();

/**
 * A database whose transaction stops at the read of its write stamp (after its plan and its
 * counters, before its ClickHouse write) until `release` is called.
 */
function heldAtStamp(): { db: Db; held: Promise<void>; release: () => void } {
  const db = drizzle(pool, { schema }) as unknown as Db;
  let reached: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const transaction = ((run: (tx: Db) => Promise<unknown>, config?: unknown) =>
    db.transaction(async (tx) => {
      const execute = async (query: SQL) => {
        if (dialect.sqlToQuery(query).sql.includes("clock_timestamp()")) {
          reached();
          await released;
        }
        return tx.execute(query);
      };
      const wrapped = new Proxy(tx, {
        get: (object, name) => (name === "execute" ? execute : Reflect.get(object, name, object)),
      });
      return run(wrapped as unknown as Db);
    }, config as never)) as unknown as Db["transaction"];
  const heldDb = new Proxy(db, {
    get: (object, name) =>
      name === "transaction" ? transaction : Reflect.get(object, name, object),
  });
  return { db: heldDb as Db, held, release };
}

function call(clientEventId: string): ParsedTraceEvent {
  return {
    ingestSource: "runtime",
    clientEventId,
    eventId: clientEventId,
    sourceId: "worker-a",
    invocationId: null,
    traceId: "t1",
    spanId: null,
    turnId: null,
    type: "invoke_end",
    schemaVersion: 2,
    sessionId: "session-1",
    occurredAt: new Date(Date.now() - 60_000),
    toolId: "get_weather",
    skillId: null,
    query: null,
    origin: null,
    tookMs: 12,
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
    payload: {},
    hits: [],
  } as ParsedTraceEvent;
}

test(
  "two batches with the same events at the same time store and count them once",
  needsServer,
  async () => {
    await clearTraceTables();
    await pool.query("delete from tool_usage_counters");
    const batch = [call("c1"), call("c2")];
    const first = heldAtStamp();
    const one = consolidateTraceEvents(PROJECT, batch, first.db);
    await first.held;
    // The first batch has planned and counted; the second one comes now.
    const plain = drizzle(pool, { schema }) as unknown as Db;
    const two = consolidateTraceEvents(PROJECT, batch, plain);
    // Long enough for the second batch to plan, if nothing makes it wait.
    await new Promise((resolve) => setTimeout(resolve, 500));
    first.release();
    const accepted = (await Promise.all([one, two])).map((result) => result.accepted).sort();
    assert.deepEqual(accepted, [0, 2], "one batch stores the two events, the other none");
    const { rows } = await pool.query<{ calls: string; total_duration_ms: string }>(
      "select calls, total_duration_ms from tool_usage_counters",
    );
    assert.deepEqual(rows, [{ calls: "2", total_duration_ms: "24" }]);
    const events = await chTestRows<{ n: number }>(
      "SELECT toInt32(count()) AS n FROM trace_events FINAL WHERE is_deleted = 0",
    );
    assert.deepEqual(events, [{ n: 2 }]);
  },
);

test("a batch locks its events by bucket: few keys, in order, the same for the same events", () => {
  const big = Array.from({ length: 5_000 }, (_, i) => call(`c${i}`));
  const keys = eventLockKeys(PROJECT, traceEventLockKeys(PROJECT, big));
  assert.ok(keys.length <= EVENT_LOCK_BUCKETS, `${keys.length} keys`);
  const sorted = [...keys].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  assert.deepEqual(keys, sorted, "ascending, so two batches never wait in a circle");
  const one = eventLockKeys(PROJECT, traceEventLockKeys(PROJECT, [call("c1")]));
  assert.ok(one.length >= 1 && one.length <= 2, "an event locks its id and its event_id");
  assert.deepEqual(eventLockKeys(PROJECT, traceEventLockKeys(PROJECT, [call("c1")])), one);
  assert.ok(
    one.every((key) => keys.includes(key)),
    "the big batch locks the buckets of c1 too",
  );
  const other = "33333333-3333-4333-8333-333333333333";
  assert.notDeepEqual(eventLockKeys(other, traceEventLockKeys(other, [call("c1")])), one);
});

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
import { storedSpanIds } from "@/lib/ingest/otlp/clickhouse-reads";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { openClickHouse } from "./client";
import { quoteIdentifier, runClickHouseMigrations } from "./migrate";
import { ClickHouseOnlyWriteError, readAfterWriteSettings } from "./only";
import { CLICKHOUSE_SKIP, setClickHouseForWrites, testClickHouseSettings } from "./test-support";

/**
 * RTL-2250, the read-after-write rule of `telemetry.clickhouse.only` on a cluster: a write waits
 * for every replica (`readAfterWriteSettings`), so a read on any replica sees a row the same batch
 * wrote, and a replica that cannot take the write fails the batch, which the queue tries again.
 * Needs two replicas of one shard (`test-cluster/docker-compose.yml`): `TEST_CLICKHOUSE_URL` on
 * one, `TEST_CLICKHOUSE_REPLICA_URL` on the other, `TEST_CLICKHOUSE_CLUSTER` their cluster.
 */

const CLUSTER = process.env.TEST_CLICKHOUSE_CLUSTER?.trim() || undefined;
const REPLICA_URL = process.env.TEST_CLICKHOUSE_REPLICA_URL?.trim() || undefined;
const skip =
  CLICKHOUSE_SKIP ||
  (CLUSTER && REPLICA_URL
    ? false
    : "TEST_CLICKHOUSE_CLUSTER and TEST_CLICKHOUSE_REPLICA_URL are not set");

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";

type Db = ReturnType<typeof getDb>;

const database = `ratel_test_${randomBytes(6).toString("hex")}`;
let writer: ClickHouseClient;
let replica: ClickHouseClient;
let db: Db;
let restore: () => Promise<void>;
let pglite: Awaited<ReturnType<typeof createMigratedPGlite>>;

before(async () => {
  if (skip) return;
  const settings = testClickHouseSettings(database, { cluster: CLUSTER });
  await runClickHouseMigrations({ settings, log: () => undefined });
  writer = await openClickHouse(settings);
  const url = new URL(REPLICA_URL ?? "");
  replica = createClient({
    url: `${url.protocol}//${url.host}`,
    username: decodeURIComponent(url.username) || undefined,
    password: decodeURIComponent(url.password) || undefined,
    database,
  });
  restore = await setClickHouseForWrites(settings);
  process.env.CLICKHOUSE_CLUSTER = CLUSTER;
  process.env.CLICKHOUSE_ONLY = "1";
  resetConfigForTests();
  pglite = await createMigratedPGlite();
  await pglite.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  db = drizzle(pglite, { schema }) as unknown as Db;
});

after(async () => {
  if (skip) return;
  delete process.env.CLICKHOUSE_CLUSTER;
  delete process.env.CLICKHOUSE_ONLY;
  await restore();
  try {
    await writer.command({
      query: `DROP DATABASE IF EXISTS ${quoteIdentifier(database)} ON CLUSTER ${quoteIdentifier(CLUSTER ?? "")} SYNC`,
    });
  } finally {
    await writer.close();
    await replica.close();
    await pglite.close();
  }
});

test("the rule waits for every replica of the shard", { skip }, async () => {
  assert.deepEqual(await readAfterWriteSettings(writer), {
    insert_quorum: "2",
    insert_quorum_timeout: 10_000,
  });
});

test("a span the batch wrote is read at once on the other replica", { skip }, async () => {
  for (let n = 1; n <= 20; n += 1) {
    const row = span(n);
    const { accepted } = await insertOtelSpans(P, [row], db);
    assert.equal(accepted, 1);
    const seen = await storedSpanIds(replica, P, [row.id as string]);
    assert.ok(seen.has(row.id as string), `span ${n} is on the other replica`);
  }
});

test("a replica that cannot take the write fails the batch, and the next try stores it", {
  skip,
  timeout: 120_000,
}, async () => {
  const row = span(99);
  await replica.command({ query: "SYSTEM STOP FETCHES spans" });
  await replica.command({ query: "SYSTEM STOP REPLICATION QUEUES spans" });
  try {
    await assert.rejects(
      insertOtelSpans(P, [row], db),
      (error) => error instanceof ClickHouseOnlyWriteError,
    );
  } finally {
    await replica.command({ query: "SYSTEM START REPLICATION QUEUES spans" });
    await replica.command({ query: "SYSTEM START FETCHES spans" });
  }
  await replica.command({ query: "SYSTEM SYNC REPLICA spans" });
  // The failed quorum may have left the row on the first replica: the try again counts it stored
  // or fresh, and either way one live row remains.
  await insertOtelSpans(P, [row], db);
  assert.ok((await storedSpanIds(replica, P, [row.id as string])).has(row.id as string));
  const [count] = await (
    await replica.query({
      query: "SELECT count() AS n FROM spans FINAL WHERE id = {id:String} AND is_deleted = 0",
      query_params: { id: row.id },
      format: "JSONEachRow",
    })
  ).json<{ n: string }>();
  assert.equal(Number(count?.n), 1);
});

function span(n: number): NewOtelSpan {
  const startedAt = new Date(Date.UTC(2026, 11, 1, 10, 0, n, 123));
  const hex = n.toString(16).padStart(12, "0");
  return {
    id: `00000000-0000-4000-8000-${hex}`,
    projectId: P,
    receivedAt: startedAt,
    traceId: `trace-${n}`,
    spanId: hex.padStart(16, "0"),
    parentSpanId: null,
    name: "agent.run",
    kind: 1,
    spanClass: "other",
    startedAt,
    endedAt: new Date(startedAt.getTime() + 100),
    durationMs: 100,
    statusCode: 1,
    attributes: { "app.name": "demo" },
  };
}

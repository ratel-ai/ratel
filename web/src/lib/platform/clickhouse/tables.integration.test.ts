import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readClickHouseMigrations, renderClickHouseSql } from "./migrate";
import { CLICKHOUSE_SKIP, createTestClickHouse, type TestClickHouse } from "./test-support";

/**
 * The eight telemetry tables (ADR-0025, "The tables"), on a database migrated with the real files.
 * Against `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */
type Table = { sortingKey: string; partitionKey: string; row: Record<string, unknown> };

const P = "11111111-1111-1111-1111-111111111111";
const T0 = "2026-12-01 10:00:00.000000";

const TABLES: Record<string, Table> = {
  spans: {
    sortingKey: "project_id, toDate(started_at), trace_id, span_id",
    partitionKey: "toYYYYMM(started_at)",
    row: { project_id: P, trace_id: "t1", span_id: "s1", id: "a", started_at: T0, ended_at: T0 },
  },
  traces: {
    sortingKey: "project_id, trace_id",
    partitionKey: "",
    row: { project_id: P, trace_id: "t1", started_at: T0, updated_at: T0 },
  },
  logs: {
    sortingKey: "project_id, toDate(occurred_at), trace_id, id",
    partitionKey: "toYYYYMM(occurred_at)",
    row: { project_id: P, occurred_at: T0, trace_id: "t1", id: "l1", event_name: "e" },
  },
  scores: {
    sortingKey: "project_id, toDate(trace_started_at), scorer_id, trace_id",
    partitionKey: "toYYYYMM(trace_started_at)",
    row: { project_id: P, trace_started_at: T0, scorer_id: "c1", trace_id: "t1", scored_at: T0 },
  },
  scorers: {
    sortingKey: "project_id, scorer_id",
    partitionKey: "",
    row: { project_id: P, scorer_id: "c1", name: "n", created_at: T0, updated_at: T0 },
  },
  model_calls: {
    sortingKey: "project_id, dedupe_hash",
    partitionKey: "",
    row: { project_id: P, dedupe_hash: "h1", id: "m1", occurred_at: T0, received_at: T0 },
  },
  tool_calls: {
    sortingKey: "project_id, id",
    partitionKey: "",
    row: {
      project_id: P,
      id: "x1",
      tool: "search",
      status: "ok",
      occurred_at: T0,
      received_at: T0,
      source: "sdk",
    },
  },
  trace_tasks: {
    sortingKey: "project_id, trace_id",
    partitionKey: "",
    row: { project_id: P, trace_id: "t1", tasks: ["a"], trace_started_at: T0, updated_at: T0 },
  },
};

let db: TestClickHouse | undefined;
before(async () => {
  if (!CLICKHOUSE_SKIP) db = await createTestClickHouse();
});
after(async () => {
  await db?.drop();
});

async function rows<T>(query: string, params: Record<string, unknown> = {}): Promise<T[]> {
  assert.ok(db);
  const result = await db.client.query({ query, query_params: params, format: "JSONEachRow" });
  return result.json<T>();
}

test("a migrated database has the eight tables, with their keys and partitions", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const shown = await rows<{ name: string }>("SHOW TABLES");
  assert.deepEqual(
    shown
      .map((row) => row.name)
      .filter((name) => name !== "ratel_migrations")
      .sort(),
    Object.keys(TABLES).sort(),
  );
  const meta = await rows<{
    name: string;
    engine: string;
    sorting_key: string;
    partition_key: string;
  }>(
    "SELECT name, engine, sorting_key, partition_key FROM system.tables WHERE database = currentDatabase() AND name != 'ratel_migrations'",
  );
  for (const table of meta) {
    const want = TABLES[table.name];
    assert.ok(want, table.name);
    assert.equal(table.engine, "ReplacingMergeTree", table.name);
    assert.equal(table.sorting_key, want.sortingKey, table.name);
    assert.equal(table.partition_key, want.partitionKey, table.name);
  }
});

for (const [name, table] of Object.entries(TABLES)) {
  test(`${name}: FINAL reads the newest of two versions, and a deleted row not at all`, {
    skip: CLICKHOUSE_SKIP,
  }, async () => {
    assert.ok(db);
    const insert = (values: Record<string, unknown>[]) =>
      db?.client.insert({ table: name, values, format: "JSONEachRow" });
    await insert([{ ...table.row, version: 1 }]);
    await insert([{ ...table.row, version: 2 }]);
    const live = await rows<{ version: string | number }>(`SELECT version FROM ${name} FINAL`);
    assert.deepEqual(
      live.map((row) => Number(row.version)),
      [2],
    );
    await insert([{ ...table.row, version: 3, is_deleted: 1 }]);
    assert.deepEqual(await rows(`SELECT version FROM ${name} FINAL`), []);
  });
}

test("with a cluster, each table is Replicated and created ON CLUSTER", () => {
  for (const migration of readClickHouseMigrations()) {
    const sql = renderClickHouseSql(migration.sql, "ratel");
    assert.match(sql, /ON CLUSTER `ratel`/, migration.name);
    // A migration that changes a table (ALTER) creates no engine.
    if (!/CREATE TABLE/.test(sql)) continue;
    assert.match(
      sql,
      /ENGINE = ReplicatedReplacingMergeTree\('[^']+', '\{replica\}', version, is_deleted\)/,
      migration.name,
    );
  }
});

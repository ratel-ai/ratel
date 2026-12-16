import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { openClickHouse } from "./client";
import {
  quoteIdentifier,
  readClickHouseMigrations,
  renderClickHouseSql,
  runClickHouseMigrations,
  splitStatements,
} from "./migrate";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  type TestClickHouse,
  testClickHouseSettings,
} from "./test-support";

/**
 * The telemetry tables (ADR-0025, "The tables"), on a database migrated with the real files.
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
  trace_events: {
    sortingKey: "project_id, id",
    partitionKey: "",
    row: {
      project_id: P,
      id: "e1",
      type: "search",
      received_at: T0,
      event_time: T0,
      client_event_id: "c1",
      payload: "{}",
    },
  },
  trace_event_hits: {
    sortingKey: "project_id, trace_event_id, rank",
    partitionKey: "",
    row: {
      project_id: P,
      trace_event_id: "e1",
      rank: 0,
      id: "h1",
      target_type: "tool",
      target_id: "search",
      event_time: T0,
      received_at: T0,
    },
  },
  trace_tasks: {
    sortingKey: "project_id, trace_id",
    partitionKey: "",
    row: { project_id: P, trace_id: "t1", tasks: ["a"], trace_started_at: T0, updated_at: T0 },
  },
  project_names: {
    sortingKey: "project_id",
    partitionKey: "",
    row: { project_id: P, project_name: "n", updated_at: T0 },
  },
};

/**
 * The tables ClickHouse derives from `spans` (ADR-0029): the agent run rollup, its marks, its queue
 * and its coverage, with their engines and keys; and the views that fill the first two.
 */
const DERIVED_TABLES: Record<string, { engine: string; sortingKey: string; partitionKey: string }> =
  {
    agent_run_rollup: {
      engine: "ReplacingMergeTree",
      sortingKey: "project_id, day, trace_id",
      partitionKey: "toYYYYMM(day)",
    },
    agent_run_marks: {
      engine: "ReplacingMergeTree",
      sortingKey: "project_id, day, trace_id",
      partitionKey: "toYYYYMM(day)",
    },
    agent_run_rollup_queue: { engine: "MergeTree", sortingKey: "marked_at", partitionKey: "" },
    agent_run_rollup_coverage: { engine: "MergeTree", sortingKey: "recorded_at", partitionKey: "" },
  };
const VIEWS = ["agent_run_rollup_marks", "agent_run_rollup_queue_feed"];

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

test("a migrated database has the ten tables and the derived ones, with their keys and partitions", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const shown = await rows<{ name: string }>("SHOW TABLES");
  assert.deepEqual(
    shown
      .map((row) => row.name)
      .filter((name) => name !== "ratel_migrations")
      .sort(),
    [...Object.keys(TABLES), ...Object.keys(DERIVED_TABLES), ...VIEWS].sort(),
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
    if (VIEWS.includes(table.name)) {
      assert.equal(table.engine, "MaterializedView", table.name);
      continue;
    }
    const derived = DERIVED_TABLES[table.name];
    if (derived) {
      assert.deepEqual(
        { engine: table.engine, sortingKey: table.sorting_key, partitionKey: table.partition_key },
        derived,
        table.name,
      );
      continue;
    }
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
    const engines = [...sql.matchAll(/ENGINE = (\w+)/g)].map((match) => match[1]);
    assert.ok(engines.length > 0, migration.name);
    for (const engine of engines) assert.match(engine ?? "", /^Replicated/, migration.name);
    if (!/agent_run_/.test(sql)) {
      assert.match(
        sql,
        /ENGINE = ReplicatedReplacingMergeTree\('[^']+', '\{replica\}', version, is_deleted\)/,
        migration.name,
      );
    }
  }
});

test("the rollup migration on a database with no span covers all time", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const fresh = await createTestClickHouse();
  try {
    const result = await fresh.client.query({
      query: "SELECT toUnixTimestamp64Milli(covered_since) AS at FROM agent_run_rollup_coverage",
      format: "JSONEachRow",
    });
    assert.deepEqual(await result.json(), [{ at: 0 }]);
  } finally {
    await fresh.drop();
  }
});

test("the agent run rollup migration is safe to run twice", { skip: CLICKHOUSE_SKIP }, async () => {
  assert.ok(db);
  const migration = readClickHouseMigrations().find(
    (file) => file.name === "0011_agent_run_rollup",
  );
  assert.ok(migration);
  for (const statement of splitStatements(renderClickHouseSql(migration.sql))) {
    await db.client.command({ query: statement });
  }
});

/** The migration of the skip index on the row id of spans and logs (RTL-2227). */
const ID_INDEX = "0009_id_index";

/** The bloom-filter skip indexes on `id` of the current database: `<table>.<index>`. */
async function idIndexes(client: TestClickHouse["client"]): Promise<string[]> {
  const result = await client.query({
    query: `SELECT table, name, type, expr FROM system.data_skipping_indices
      WHERE database = currentDatabase() AND expr = 'id' ORDER BY table`,
    format: "JSONEachRow",
  });
  const found = await result.json<{ table: string; name: string; type: string; expr: string }>();
  return found.map((row) => `${row.table}.${row.name}:${row.type}`);
}

/** Each statement of the index migration, run on the database of `client` once more. */
async function applyIdIndexAgain(
  client: TestClickHouse["client"],
  cluster?: string,
): Promise<void> {
  const migration = readClickHouseMigrations().find((file) => file.name === ID_INDEX);
  assert.ok(migration, `${ID_INDEX}.sql exists`);
  for (const statement of splitStatements(renderClickHouseSql(migration.sql, cluster))) {
    await client.command({ query: statement });
  }
}

test("the migrated spans and logs have a bloom-filter index on id; the migration runs twice", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  assert.ok(db);
  assert.deepEqual(await idIndexes(db.client), [
    "logs.id_bloom_filter:bloom_filter",
    "spans.id_bloom_filter:bloom_filter",
  ]);
  await applyIdIndexAgain(db.client);
  assert.deepEqual(await idIndexes(db.client), [
    "logs.id_bloom_filter:bloom_filter",
    "spans.id_bloom_filter:bloom_filter",
  ]);
});

test("the index migration only adds: the rows stay and a lookup by id reads them", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  assert.ok(db);
  // A row stored before the index (as in production) is found by id after it runs again.
  await db.client.insert({
    table: "spans",
    values: [{ ...TABLES.spans?.row, id: "before-index", version: 1 }],
    format: "JSONEachRow",
  });
  await applyIdIndexAgain(db.client);
  const found = await rows<{ id: string }>("SELECT id FROM spans WHERE id = {id:String}", {
    id: "before-index",
  });
  assert.deepEqual(found, [{ id: "before-index" }]);
});

/**
 * A cluster with Keeper and the `{shard}` and `{replica}` macros, named in
 * `TEST_CLICKHOUSE_CLUSTER` (the CI server has none, so this runs where one is set up).
 */
const TEST_CLUSTER = process.env.TEST_CLICKHOUSE_CLUSTER?.trim() || undefined;

test("with a cluster, every migration runs and the index migration runs twice", {
  skip: CLICKHOUSE_SKIP || (TEST_CLUSTER ? false : "TEST_CLICKHOUSE_CLUSTER is not set"),
}, async () => {
  const settings = testClickHouseSettings(`ratel_test_${randomBytes(6).toString("hex")}`, {
    cluster: TEST_CLUSTER,
  });
  await runClickHouseMigrations({ settings, log: () => undefined });
  const client = await openClickHouse(settings);
  try {
    await applyIdIndexAgain(client, TEST_CLUSTER);
    assert.deepEqual(await idIndexes(client), [
      "logs.id_bloom_filter:bloom_filter",
      "spans.id_bloom_filter:bloom_filter",
    ]);
    const engines = await (
      await client.query({
        query: `SELECT engine FROM system.tables WHERE database = currentDatabase()
          AND name IN ('spans', 'logs')`,
        format: "JSONEachRow",
      })
    ).json<{ engine: string }>();
    assert.deepEqual(
      engines.map((row) => row.engine),
      ["ReplicatedReplacingMergeTree", "ReplicatedReplacingMergeTree"],
    );
  } finally {
    await client.command({
      query: `DROP DATABASE IF EXISTS ${quoteIdentifier(settings.database)} ON CLUSTER ${quoteIdentifier(TEST_CLUSTER ?? "")} SYNC`,
    });
    await client.close();
  }
});

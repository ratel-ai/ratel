import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { resetConfigForTests } from "@/config";
import { closeClickHouse } from "./client";
import { setClickHouseReadinessForTest } from "./readiness-state";
import {
  clickHouseWritesEnabled,
  executeAndWrite,
  type ReadDb,
  type TableReader,
  withClickHouseWrites,
  writeClickHouse,
  writeClickHouseWhere,
} from "./write";

const dialect = new PgDialect();
const P = "11111111-1111-4111-8111-111111111111";

/** A database that records each statement's SQL and answers each with `rows`. */
function recordingDb(rows: (text: string) => unknown[] = () => []) {
  const statements: string[] = [];
  const db = {
    execute: async (query: Parameters<ReadDb["execute"]>[0]) => {
      const text = dialect.sqlToQuery(query as never).sql;
      statements.push(text);
      return { rows: rows(text) };
    },
  } as unknown as ReadDb;
  return { db, statements };
}

const reader: TableReader = {
  table: "spans",
  keyExpr: "id",
  read: async (_db, projectId, keys, version) =>
    keys.map((key) => ({ project_id: projectId, id: key, version, is_deleted: 0, _key: key })),
};

async function withUrl<T>(
  url: string | undefined,
  run: () => Promise<T>,
  migrated = true,
): Promise<T> {
  const saved = process.env.CLICKHOUSE_URL;
  if (url === undefined) delete process.env.CLICKHOUSE_URL;
  else process.env.CLICKHOUSE_URL = url;
  resetConfigForTests();
  await closeClickHouse();
  setClickHouseReadinessForTest(migrated);
  try {
    return await run();
  } finally {
    if (saved === undefined) delete process.env.CLICKHOUSE_URL;
    else process.env.CLICKHOUSE_URL = saved;
    resetConfigForTests();
    await closeClickHouse();
  }
}

test("without a ClickHouse URL no ClickHouse write runs: no read, no client", async () => {
  await withUrl(undefined, async () => {
    const { db, statements } = recordingDb(() => [{ project_id: P, row_key: "a" }]);
    await writeClickHouse(db, reader, [{ projectId: P, key: "a" }]);
    await writeClickHouseWhere(db, reader, sql`select ${P}, 'a'`);
    assert.deepEqual(statements, [], "nothing is read for ClickHouse");

    // The statement runs, and only it.
    await executeAndWrite(db, reader, sql`delete from otel_spans returning project_id, 'a'`);
    assert.equal(statements.length, 1);
    assert.match(statements[0] ?? "", /delete from otel_spans/);

    assert.equal(await withClickHouseWrites(db, async () => 42), 42);
  });
});

test("with a URL but migrations not known to be complete, no ClickHouse write runs", async () => {
  await withUrl(
    "http://127.0.0.1:9",
    async () => {
      assert.equal(clickHouseWritesEnabled(), false);
      const { db, statements } = recordingDb(() => [{ project_id: P, row_key: "a" }]);
      await writeClickHouse(db, reader, [{ projectId: P, key: "a" }]);
      assert.deepEqual(statements, [], "nothing is read for ClickHouse");
    },
    false,
  );
});

test("a write inside withClickHouseWrites waits until the work is done", async () => {
  await withUrl("http://127.0.0.1:9", async () => {
    const { db, statements } = recordingDb((text) =>
      text.includes("statement_timestamp") ? [{ version: "1" }] : [],
    );
    let doneBeforeRead = false;
    await withClickHouseWrites(db, async () => {
      await writeClickHouse(db, reader, [{ projectId: P, key: "a" }]);
      assert.deepEqual(statements, [], "nothing is read before the work ends");
      doneBeforeRead = true;
    });
    assert.ok(doneBeforeRead);
    assert.ok(statements.some((text) => text.includes("statement_timestamp")));
  });
});

test("a ClickHouse write that fails is tried three times, logged and counted; it never throws", async () => {
  await withUrl("http://127.0.0.1:9", async () => {
    const { db, statements } = recordingDb((text) =>
      text.includes("statement_timestamp") ? [{ version: "1" }] : [],
    );
    await writeClickHouse(db, reader, [
      { projectId: P, key: "a" },
      { projectId: P, key: "b" },
    ]);
    assert.equal(
      statements.filter((text) => text.includes("statement_timestamp")).length,
      3,
      "three tries",
    );
    const counted = statements.filter((text) => text.includes("telemetry_write_failures"));
    assert.equal(counted.length, 1, "one failure counted for the table");
  });
});

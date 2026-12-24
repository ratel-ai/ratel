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
  syncKeys,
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

/** A reader of a copied table that stays in Postgres (a read-back of the trace data throws). */
const reader: TableReader = {
  table: "scorers",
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
    await executeAndWrite(db, reader, sql`delete from trace_scorers returning project_id, 'a'`);
    assert.equal(statements.length, 1);
    assert.match(statements[0] ?? "", /delete from trace_scorers/);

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

/** A ClickHouse client that records each request and answers each read with `stored`. */
function recordingClient(stored: Record<string, unknown>[]) {
  const reads: string[] = [];
  const commands: string[] = [];
  const inserts: { table: string; rows: number }[] = [];
  const client = {
    query: async ({ query }: { query: string }) => {
      reads.push(query);
      return { json: async () => stored };
    },
    command: async ({ query }: { query: string }) => {
      commands.push(query);
    },
    insert: async ({ table, values }: { table: string; values: unknown[] }) => {
      inserts.push({ table, rows: values.length });
    },
  } as unknown as Parameters<typeof syncKeys>[0];
  return { client, reads, commands, inserts };
}

/** Spans as Postgres holds them now: span `a` starts on 2026-12-03. */
const spans: TableReader = {
  table: "spans",
  keyExpr: "id",
  sortKey: { day: "started_at", columns: ["trace_id", "span_id"] },
  read: async (_db, projectId, keys, version) =>
    keys.map((key) => ({
      project_id: projectId,
      id: key,
      trace_id: "t1",
      span_id: `s-${key}`,
      started_at: "2026-12-03 10:00:00.000000",
      version,
      is_deleted: 0,
      _key: key,
    })),
};

test("the cleanup of a write with no moved row writes no row to ClickHouse and never reads with FINAL", async () => {
  const { db } = recordingDb();
  // ClickHouse holds span `a` under the key it has now: the same day, trace and span id.
  const { client, reads, commands, inserts } = recordingClient([
    { _k: "a", _sort: ["2026-12-03", "t1", "s-a"] },
  ]);
  await syncKeys(client, db, spans, P, ["a"], 7);
  assert.deepEqual(inserts, [{ table: "spans", rows: 1 }], "only the row itself is written");
  assert.deepEqual(commands, [], "no delete row is written");
  assert.ok(reads.length > 0, "the cleanup looks the stored keys up");
  for (const query of [...reads, ...commands]) assert.doesNotMatch(query, /\bFINAL\b/);
});

test("the cleanup deletes the row under its old sorting key, without FINAL, only for the key that moved", async () => {
  const { db } = recordingDb();
  const { client, reads, commands } = recordingClient([
    // `a` moved: ClickHouse still holds it under 2026-12-01. `b` did not move.
    { _k: "a", _sort: ["2026-12-01", "t1", "s-a"] },
    { _k: "a", _sort: ["2026-12-03", "t1", "s-a"] },
    { _k: "b", _sort: ["2026-12-03", "t1", "s-b"] },
  ]);
  await syncKeys(client, db, spans, P, ["a", "b"], 7);
  assert.equal(commands.length, 1, "one insert of delete rows");
  assert.match(commands[0] ?? "", /is_deleted/);
  for (const query of [...reads, ...commands]) assert.doesNotMatch(query, /\bFINAL\b/);
});

test("a start that moves inside its day keeps its sorting key: no delete row", async () => {
  const { db } = recordingDb();
  const { client, commands } = recordingClient([{ _k: "a", _sort: ["2026-12-03", "t1", "s-a"] }]);
  const moved: TableReader = {
    ...spans,
    read: async (...args) =>
      (await spans.read(...args)).map((row) => ({
        ...row,
        started_at: "2026-12-03 23:59:59.999999",
      })),
  };
  await syncKeys(client, db, moved, P, ["a"], 7);
  assert.deepEqual(commands, []);
});

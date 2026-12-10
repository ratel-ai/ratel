import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { openClickHouse } from "./client";
import { JOURNAL_TABLE, quoteIdentifier, runClickHouseMigrations } from "./migrate";
import { CLICKHOUSE_SKIP, createTestClickHouse, testClickHouseSettings } from "./test-support";

/**
 * Against a real server: `TEST_CLICKHOUSE_URL` (the CI job `clickhouse` starts one). Without it,
 * nothing runs here.
 */
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "test-fixtures");
const dropped: Array<() => Promise<void>> = [];
after(async () => {
  for (const drop of dropped) await drop();
});

/** A database name of its own, dropped after the file. */
function scratchSettings() {
  const settings = testClickHouseSettings(`ratel_test_${randomBytes(6).toString("hex")}`);
  dropped.push(async () => {
    const client = await openClickHouse(settings, { database: null });
    try {
      await client.command({
        query: `DROP DATABASE IF EXISTS ${quoteIdentifier(settings.database)}`,
      });
    } finally {
      await client.close();
    }
  });
  return settings;
}

test("the runner creates the database, applies each file once and records it", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const settings = scratchSettings();
  const migrationsFolder = join(fixtures, "good");
  const lines: string[] = [];
  const first = await runClickHouseMigrations({
    settings,
    migrationsFolder,
    log: (line) => lines.push(line),
  });
  assert.deepEqual(first, ["0001_first", "0002_second"]);
  assert.deepEqual(lines, ["[clickhouse] applied 0001_first", "[clickhouse] applied 0002_second"]);
  const again = await runClickHouseMigrations({ settings, migrationsFolder, log: () => undefined });
  assert.deepEqual(again, []);

  const client = await openClickHouse(settings);
  try {
    const tables = await (
      await client.query({ query: "SHOW TABLES", format: "JSONEachRow" })
    ).json<{ name: string }>();
    assert.deepEqual(
      tables.map((row) => row.name).sort(),
      ["first", JOURNAL_TABLE, "second"].sort(),
    );
    const journal = await (
      await client.query({
        query: `SELECT name FROM ${JOURNAL_TABLE} FINAL ORDER BY name`,
        format: "JSONEachRow",
      })
    ).json<{ name: string }>();
    assert.deepEqual(
      journal.map((row) => row.name),
      ["0001_first", "0002_second"],
    );
  } finally {
    await client.close();
  }
});

test("an applied file that changed stops the runner before it applies anything", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const settings = scratchSettings();
  await runClickHouseMigrations({
    settings,
    migrationsFolder: join(fixtures, "good"),
    log: () => undefined,
  });
  await assert.rejects(
    runClickHouseMigrations({
      settings,
      migrationsFolder: join(fixtures, "changed"),
      log: () => undefined,
    }),
    /0001_first changed after it was applied/,
  );
});

test("the test helper gives a migrated throwaway database and drops it", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const db = await createTestClickHouse({ migrationsFolder: join(fixtures, "good") });
  const exists = async () => {
    const server = await openClickHouse(db.settings, { database: null });
    try {
      const rows = await (
        await server.query({
          query: "SELECT count() AS n FROM system.databases WHERE name = {name:String}",
          query_params: { name: db.database },
          format: "JSONEachRow",
        })
      ).json<{ n: string | number }>();
      return Number(rows[0]?.n) === 1;
    } finally {
      await server.close();
    }
  };
  await db.client.insert({
    table: "first",
    values: [
      { project_id: "p", id: "a", version: 1, is_deleted: 0 },
      { project_id: "p", id: "a", version: 2, is_deleted: 0 },
    ],
    format: "JSONEachRow",
  });
  const rows = await (
    await db.client.query({ query: "SELECT version FROM first FINAL", format: "JSONEachRow" })
  ).json<{ version: string | number }>();
  assert.deepEqual(
    rows.map((row) => Number(row.version)),
    [2],
  );
  assert.equal(await exists(), true);
  await db.drop();
  assert.equal(await exists(), false);
});

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  pendingClickHouseMigrations,
  quoteIdentifier,
  readClickHouseMigrations,
  renderClickHouseSql,
  runMigrationStep,
  splitStatements,
} from "./migrate";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "test-fixtures");

test("without a cluster the SQL keeps its plain engine and loses {on_cluster}", () => {
  const sql =
    "CREATE TABLE IF NOT EXISTS spans {on_cluster} (id String) ENGINE = ReplacingMergeTree(version, is_deleted) ORDER BY id";
  assert.equal(
    renderClickHouseSql(sql),
    "CREATE TABLE IF NOT EXISTS spans (id String) ENGINE = ReplacingMergeTree(version, is_deleted) ORDER BY id",
  );
});

test("with a cluster each engine is its Replicated twin and DDL runs ON CLUSTER", () => {
  const sql = [
    "CREATE TABLE IF NOT EXISTS spans {on_cluster} (id String) ENGINE = ReplacingMergeTree(version, is_deleted) ORDER BY id;",
    "CREATE TABLE IF NOT EXISTS plain {on_cluster} (id String) ENGINE = MergeTree() ORDER BY id;",
  ].join("\n");
  const rendered = renderClickHouseSql(sql, "ratel");
  assert.match(
    rendered,
    /spans ON CLUSTER `ratel` \(id String\) ENGINE = ReplicatedReplacingMergeTree\('\/clickhouse\/tables\/\{shard\}\/\{database\}\/\{table\}', '\{replica\}', version, is_deleted\)/,
  );
  assert.match(
    rendered,
    /plain ON CLUSTER `ratel` \(id String\) ENGINE = ReplicatedMergeTree\('\/clickhouse\/tables\/\{shard\}\/\{database\}\/\{table\}', '\{replica\}'\) ORDER BY id/,
  );
});

test("a file splits into its statements, without comment lines", () => {
  assert.deepEqual(
    splitStatements("-- note\nCREATE TABLE a (x String);\n\nALTER TABLE a ADD COLUMN y String;\n"),
    ["CREATE TABLE a (x String)", "ALTER TABLE a ADD COLUMN y String"],
  );
});

test("files are read by number, with a checksum of their SQL", () => {
  const files = readClickHouseMigrations(join(fixtures, "good"));
  assert.deepEqual(
    files.map((file) => file.name),
    ["0001_first", "0002_second"],
  );
  assert.equal(files[0]?.checksum.length, 64);
});

test("only files not in the journal are pending; a changed or missing file is drift", () => {
  const files = readClickHouseMigrations(join(fixtures, "good"));
  const [first, second] = files;
  assert.ok(first && second);
  assert.deepEqual(pendingClickHouseMigrations(files, []), files);
  assert.deepEqual(
    pendingClickHouseMigrations(files, [{ name: first.name, checksum: first.checksum }]),
    [second],
  );
  assert.throws(
    () => pendingClickHouseMigrations(files, [{ name: first.name, checksum: "other" }]),
    /0001_first changed after it was applied/,
  );
  assert.throws(
    () => pendingClickHouseMigrations(files, [{ name: "0009_gone", checksum: "x" }]),
    /0009_gone is applied but has no file/,
  );
});

test("names from the settings are quoted", () => {
  assert.equal(quoteIdentifier("ratel"), "`ratel`");
  assert.equal(quoteIdentifier("a`b"), "`a\\`b`");
});

test("only a type import names @clickhouse/client outside client.ts, so the driver loads lazily", () => {
  const src = join(here, "..", "..", "..");
  const offenders: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(path);
      } else if (/\.(ts|tsx|mts)$/.test(entry.name) && !entry.name.includes(".test.")) {
        const text = readFileSync(path, "utf8");
        const valueImport = /^import\s+(?!type\b)[^;]*from\s+"@clickhouse\/client"/m;
        if (valueImport.test(text)) offenders.push(relative(src, path));
      }
    }
  };
  walk(src);
  assert.deepEqual(offenders, []);
});

test("a failed ClickHouse migration ends the step with success, or fails it when ClickHouse is required", async () => {
  const failing = [
    async () => {
      throw new Error("ClickHouse refused the statement");
    },
  ];
  const logged: unknown[] = [];
  const failure = await runMigrationStep({
    postgres: async () => undefined,
    clickhouse: failing,
    onClickHouseFailure: (fault) => logged.push(fault),
  });
  assert.equal(failure?.error, "ClickHouse refused the statement");
  // CLICKHOUSE_ONLY: ClickHouse is the only store of the trace data, so the deploy stops.
  await assert.rejects(
    runMigrationStep({
      postgres: async () => undefined,
      clickhouse: failing,
      clickHouseRequired: true,
      onClickHouseFailure: (fault) => logged.push(fault),
    }),
    /ClickHouse refused the statement/,
  );
  assert.equal(logged.length, 2, "the failure is logged both times");
});

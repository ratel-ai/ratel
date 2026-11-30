import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import {
  DEFAULT_MIGRATIONS_DIR,
  type LockClient,
  MIGRATION_LOCK_KEY,
  migrateOnBootEnabled,
  withMigrationLock,
} from "./migrate";

function recordingClient() {
  const calls: Array<[string, unknown[] | undefined]> = [];
  const client: LockClient = {
    async query(text, values) {
      calls.push([text, values]);
    },
  };
  return { client, calls };
}

test("the migration runs between lock and unlock on the same connection", async () => {
  const { client, calls } = recordingClient();
  const result = await withMigrationLock(client, async () => {
    assert.equal(calls.length, 1, "locked before migrating");
    return "done";
  });
  assert.equal(result, "done");
  assert.deepEqual(calls, [
    ["select pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]],
    ["select pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]],
  ]);
});

test("a failing migration still releases the lock and rethrows", async () => {
  const { client, calls } = recordingClient();
  await assert.rejects(
    withMigrationLock(client, async () => {
      throw new Error("relation already exists");
    }),
    /already exists/,
  );
  assert.equal(calls.length, 2);
  assert.match(calls[1][0], /unlock/);
});

test("migrate on boot: on by default for OSS, off for Ratel, explicit flag wins, never without a database", () => {
  const url = { DATABASE_URL: "postgres://x" };
  const on = (env: Record<string, string>) => migrateOnBootEnabled(resolveConfig({ env }));
  assert.equal(on({ ...url }), true);
  assert.equal(on({ ...url, RATEL_COMPOSITION: "oss" }), true);
  assert.equal(on({ ...url, RATEL_COMPOSITION: "cloud" }), false);
  assert.equal(on({ ...url, DATABASE_MIGRATE_ON_BOOT: "0" }), false);
  assert.equal(on({ ...url, RATEL_COMPOSITION: "cloud", DATABASE_MIGRATE_ON_BOOT: "1" }), true);
  assert.equal(on({ DATABASE_MIGRATE_ON_BOOT: "1" }), false);
  assert.equal(on({}), false);
});

// The migrator applies only entries newer than the last one it recorded, so a lower `when` is
// skipped silently, and the integration tests read the folder while production reads the journal.
test("the journal lists every migration file, in order, with strictly increasing times", () => {
  const { entries } = JSON.parse(
    readFileSync(join(DEFAULT_MIGRATIONS_DIR, "meta/_journal.json"), "utf8"),
  ) as { entries: Array<{ tag: string; when: number }> };
  const files = readdirSync(DEFAULT_MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  assert.deepEqual(
    entries.map((entry) => `${entry.tag}.sql`),
    files,
  );
  for (let i = 1; i < entries.length; i++) {
    assert.ok(
      entries[i].when > entries[i - 1].when,
      `${entries[i].tag} is not newer than the one before`,
    );
  }
});

// The migrator runs every pending migration in one transaction, so a plain CREATE INDEX on a table
// that already holds rows blocks its writes for the whole build. From 0054 on, such an index is
// IF NOT EXISTS and its migration's comment gives the CONCURRENTLY statement to run first on a
// large database (see the RQL README on 0056). A table the same migration creates is empty.
test("an index on an existing table can be built CONCURRENTLY before the deploy", () => {
  const index =
    /^CREATE (?:UNIQUE )?INDEX (IF NOT EXISTS )?"(\w+)" ON (?:ONLY )?(?:"\w+"\.)?"(\w+)"/gim;
  const created = /^CREATE TABLE (?:IF NOT EXISTS )?(?:"\w+"\.)?"(\w+)"/gim;
  const problems: string[] = [];
  const files = readdirSync(DEFAULT_MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"));
  const read = (file: string) => readFileSync(join(DEFAULT_MIGRATIONS_DIR, file), "utf8");
  // A stack that ships in one deploy: a table that one of its migrations creates is new, and
  // empty, for the others too. The eval-core stack (ratel #462 to #524) is 0070 to 0081; the agents
  // stack (ADR-0014, plan/ratel-agents-backbone) is 0082 to 0095. Later migrations are checked as
  // usual.
  const stacks = [
    ["0070", "0082"],
    ["0082", "0096"],
  ] as const;
  const stackOf = (file: string) => stacks.find(([from, to]) => file >= from && file < to);
  const inStack = (file: string) => stackOf(file) !== undefined;
  const stackTables = (file: string) =>
    new Set(
      files
        .filter((other) => stackOf(other) === stackOf(file))
        .flatMap((other) => [...read(other).matchAll(created)].map((m) => m[1])),
    );
  for (const file of files) {
    if (file < "0054") continue;
    const text = read(file);
    const newTables = new Set([...text.matchAll(created)].map((match) => match[1]));
    for (const [, ifNotExists, name, table] of text.matchAll(index)) {
      if (newTables.has(table) || (inStack(file) && stackTables(file).has(table))) continue;
      if (!ifNotExists) problems.push(`${file}: ${name} is not IF NOT EXISTS`);
      if (!text.includes(`CREATE INDEX CONCURRENTLY IF NOT EXISTS "${name}"`))
        problems.push(`${file}: no CONCURRENTLY statement for ${name} in the comment`);
    }
  }
  assert.deepEqual(problems, []);
});

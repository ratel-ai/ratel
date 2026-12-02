import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import {
  type AppliedMigration,
  DEFAULT_MIGRATIONS_DIR,
  findMigrationDrift,
  guardedMigrate,
  type JournalMigration,
  type LockClient,
  MIGRATION_LOCK_KEY,
  type MigrationsClient,
  migrateOnBootEnabled,
  readAppliedMigrations,
  readJournalMigrations,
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
    /^CREATE (UNIQUE )?INDEX (IF NOT EXISTS )?"(\w+)" ON (?:ONLY )?(?:"\w+"\.)?"(\w+)"/gim;
  const created = /^CREATE TABLE (?:IF NOT EXISTS )?(?:"\w+"\.)?"(\w+)"/gim;
  const problems: string[] = [];
  const files = readdirSync(DEFAULT_MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"));
  const read = (file: string) => readFileSync(join(DEFAULT_MIGRATIONS_DIR, file), "utf8");
  // A stack that ships in one deploy: a table that one of its migrations creates is new, and
  // empty, for the others too. The eval-core stack (ratel #462 to #524) is 0070 to 0081; the agents
  // stack (ADR-0016, plan/ratel-agents-backbone) is 0094 to 0107. Later migrations are checked as
  // usual.
  const stacks = [
    ["0070", "0082"],
    ["0094", "0108"],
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
    for (const [, unique, ifNotExists, name, table] of text.matchAll(index)) {
      if (newTables.has(table) || (inStack(file) && stackTables(file).has(table))) continue;
      if (!ifNotExists) problems.push(`${file}: ${name} is not IF NOT EXISTS`);
      const concurrently = `CREATE ${unique ? "UNIQUE " : ""}INDEX CONCURRENTLY IF NOT EXISTS "${name}"`;
      if (!text.includes(concurrently))
        problems.push(`${file}: no CONCURRENTLY statement for ${name} in the comment`);
    }
  }
  assert.deepEqual(problems, []);
});

const journal: JournalMigration[] = [
  { tag: "0080_a", hash: "a".repeat(64), when: 100 },
  { tag: "0081_b", hash: "b".repeat(64), when: 200 },
  { tag: "0082_c", hash: "c".repeat(64), when: 300 },
];
const applied = (...rows: Array<[number, string, number]>): AppliedMigration[] =>
  rows.map(([id, hash, createdAt]) => ({ id, hash, createdAt }));

test("drift: an empty database has none, every migration is pending", () => {
  assert.deepEqual(findMigrationDrift(journal, []), { skipped: [], unknown: [] });
});

test("drift: pending migrations newer than the newest applied one are not drift", () => {
  const rows = applied([1, "a".repeat(64), 100]);
  assert.deepEqual(findMigrationDrift(journal, rows), { skipped: [], unknown: [] });
});

test("drift: a pending migration older than the newest applied one is skipped", () => {
  const rows = applied([1, "a".repeat(64), 100], [2, "c".repeat(64), 300]);
  assert.deepEqual(findMigrationDrift(journal, rows), { skipped: [journal[1]], unknown: [] });
});

test("drift: an applied migration that is not in the journal is unknown, and hides older pending ones", () => {
  const rows = applied([1, "a".repeat(64), 100], [7, "f".repeat(64), 999]);
  assert.deepEqual(findMigrationDrift(journal, rows), {
    skipped: [journal[1], journal[2]],
    unknown: [rows[1]],
  });
});

test("drift: the real journal matches its own files when fully applied", () => {
  const real = readJournalMigrations(DEFAULT_MIGRATIONS_DIR);
  assert.ok(real.length > 90);
  assert.equal(real[0].tag, "0000_identity");
  assert.match(real[0].hash, /^[0-9a-f]{64}$/);
  const rows = real.map((m, i) => ({ id: i + 1, hash: m.hash, createdAt: m.when }));
  assert.deepEqual(findMigrationDrift(real, rows), { skipped: [], unknown: [] });
});

/** Answers the applied-migrations queries from `rows`; `null` is a database without the table. */
function migrationsClient(rows: Array<{ id: number; hash: string; created_at: string }> | null) {
  const calls: string[] = [];
  const client: MigrationsClient = {
    async query(text) {
      calls.push(text);
      if (text.includes("to_regclass")) return { rows: [{ present: rows !== null }] };
      if (text.includes("__drizzle_migrations")) return { rows: rows ?? [] };
      return { rows: [] };
    },
  };
  return { client, calls };
}

test("applied migrations: a database without the drizzle table has none", async () => {
  const { client, calls } = migrationsClient(null);
  assert.deepEqual(await readAppliedMigrations(client), []);
  assert.equal(calls.length, 1, "does not query a missing table");
});

test("applied migrations: rows are read with created_at as a number", async () => {
  const { client } = migrationsClient([{ id: 3, hash: "abc", created_at: "1796069784047" }]);
  assert.deepEqual(await readAppliedMigrations(client), [
    { id: 3, hash: "abc", createdAt: 1796069784047 },
  ]);
});

test("guarded migrate: drift throws under the lock, before anything is applied", async () => {
  const real = readJournalMigrations(DEFAULT_MIGRATIONS_DIR);
  const last = real[real.length - 1];
  const foreign = "0123456789abcdef".repeat(4);
  const { client, calls } = migrationsClient([
    { id: 1, hash: real[0].hash, created_at: String(real[0].when) },
    { id: 2, hash: foreign, created_at: String(last.when + 1) },
  ]);
  let applied = false;
  await assert.rejects(
    guardedMigrate(client, DEFAULT_MIGRATIONS_DIR, async () => {
      applied = true;
    }),
    (err: Error) => {
      assert.match(err.message, new RegExp(`- ${real[1].tag} `));
      assert.match(err.message, new RegExp(`- ${last.tag} `));
      assert.match(err.message, /id 2, hash 0123456789ab, created_at \d+/);
      assert.match(err.message, /another branch/);
      assert.match(err.message, /edited/);
      return true;
    },
  );
  assert.equal(applied, false);
  assert.match(calls[0], /pg_advisory_lock/);
  assert.match(calls[calls.length - 1], /pg_advisory_unlock/);
});

test("guarded migrate: a database without drift migrates", async () => {
  const { client } = migrationsClient(null);
  let applied = false;
  await guardedMigrate(client, DEFAULT_MIGRATIONS_DIR, async () => {
    applied = true;
  });
  assert.equal(applied, true);
});

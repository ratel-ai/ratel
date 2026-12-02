import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { type Config, getConfig } from "@/config";
import { sslConfig } from "@/lib/platform/db/client";

/** Where the open-source migrations live; `database.migrationsDir` (MIGRATIONS_DIR) overrides it in the image. */
export const DEFAULT_MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");

/** One advisory lock key for every Ratel replica that migrates the same database. */
export const MIGRATION_LOCK_KEY = 0x52617465; // "Rate"

/** drizzle's record of the applied migrations: one row (id, hash, created_at) per migration. */
const APPLIED_TABLE = "drizzle.__drizzle_migrations";

export type MigrateOptions = {
  url: string;
  migrationsFolder?: string;
  sslMode?: string;
};

/** The one query surface the lock needs; `pg`'s client and a test double both have it. */
export type LockClient = {
  query(text: string, values?: unknown[]): Promise<unknown>;
};

/** The query surface the lock and the drift check need; `pg`'s client has it. */
export type MigrationsClient = {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
};

/** One journal entry: its tag (the file name without `.sql`), the sha256 of its SQL and its `when`. */
export type JournalMigration = { tag: string; hash: string; when: number };

/** One row of drizzle's applied table. drizzle stores the journal `when` as `created_at`. */
export type AppliedMigration = { id: number; hash: string; createdAt: number };

/** What drizzle would get wrong: pending migrations it would skip, applied rows the journal lacks. */
export type MigrationDrift = { skipped: JournalMigration[]; unknown: AppliedMigration[] };

/**
 * Apply pending migrations under the advisory lock. The `__drizzle_migrations` journal makes
 * re-runs idempotent. Before it applies anything, it refuses a database that has drifted from the
 * journal (see `findMigrationDrift`): drizzle compares only with the newest applied row, so it
 * would skip such migrations silently. Throws on drift or failure so a caller can refuse to serve
 * against a mismatched schema.
 */
export async function runMigrations({
  url,
  migrationsFolder,
  sslMode,
}: MigrateOptions): Promise<void> {
  const folder = migrationsFolder ?? getConfig().database.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const pool = new Pool({ connectionString: url, ssl: sslConfig(url, sslMode), max: 1 });
  try {
    const client = await pool.connect();
    try {
      await guardedMigrate(client, folder, () =>
        migrate(drizzle(client), { migrationsFolder: folder }),
      );
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

/**
 * Under the advisory lock: compare the journal in `migrationsFolder` with the applied rows, throw
 * on drift, then run `apply`. The drift check reads the rows inside the lock, so a replica that
 * migrates at the same time cannot change them between the check and `apply`.
 */
export async function guardedMigrate(
  client: MigrationsClient,
  migrationsFolder: string,
  apply: () => Promise<void>,
): Promise<void> {
  await withMigrationLock(client, async () => {
    const drift = findMigrationDrift(
      readJournalMigrations(migrationsFolder),
      await readAppliedMigrations(client),
    );
    if (drift.skipped.length > 0 || drift.unknown.length > 0) {
      throw new Error(describeDrift(drift));
    }
    await apply();
  });
}

/**
 * Hold a session-level advisory lock on `client` while `run` executes. drizzle's node-postgres
 * migrator takes no lock of its own: two replicas booting on an empty database would both see an
 * empty journal, one would create the tables and the other would fail on them. Serialized here,
 * the second waits, then finds the journal filled and applies nothing. The lock is released
 * on the same connection whether `run` succeeds or throws.
 */
export async function withMigrationLock<T>(client: LockClient, run: () => Promise<T>): Promise<T> {
  await client.query("select pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
  try {
    return await run();
  } finally {
    await client.query("select pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
  }
}

/**
 * Compare the journal with the applied rows by hash. drizzle applies a pending migration only when
 * its `when` is newer than the newest applied `created_at`, so a pending one that is older is
 * `skipped`. An applied row whose hash is in no journal entry is `unknown`: a migration of another
 * branch, or a migration file edited after it was applied.
 */
export function findMigrationDrift(
  journal: JournalMigration[],
  applied: AppliedMigration[],
): MigrationDrift {
  const appliedHashes = new Set(applied.map((row) => row.hash));
  const journalHashes = new Set(journal.map((entry) => entry.hash));
  const newest = Math.max(-Infinity, ...applied.map((row) => row.createdAt));
  return {
    skipped: journal.filter((entry) => !appliedHashes.has(entry.hash) && entry.when < newest),
    unknown: applied.filter((row) => !journalHashes.has(row.hash)),
  };
}

/** The journal entries of `migrationsFolder`, with the same hash drizzle stores when it applies them. */
export function readJournalMigrations(migrationsFolder: string): JournalMigration[] {
  const { entries } = JSON.parse(
    readFileSync(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as { entries: Array<{ tag: string }> };
  // drizzle reads the files in journal order, so the i-th file is the i-th entry.
  return readMigrationFiles({ migrationsFolder }).map((file, i) => ({
    tag: entries[i].tag,
    hash: file.hash,
    when: file.folderMillis,
  }));
}

/** The applied rows; none on a database where drizzle has not created its table yet. */
export async function readAppliedMigrations(client: MigrationsClient): Promise<AppliedMigration[]> {
  const { rows: tables } = await client.query(
    `select to_regclass('${APPLIED_TABLE}') is not null as present`,
  );
  if (!tables[0]?.present) return [];
  const { rows } = await client.query(
    `select id, hash, created_at from ${APPLIED_TABLE} order by created_at, id`,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    hash: String(row.hash),
    createdAt: Number(row.created_at),
  }));
}

/**
 * Whether the server migrates at boot. `database.migrateOnBoot` (DATABASE_MIGRATE_ON_BOOT)
 * turns it on or off. Unset: on for the open-source edition, where a server that starts against
 * an empty schema and fails on the first request is the worse default; off for Cloud, which
 * migrates as a deploy step. Never without a `database.url`.
 */
export function migrateOnBootEnabled(
  config: Pick<Config, "app" | "database"> = getConfig(),
): boolean {
  if (!config.database.url) return false;
  return config.database.migrateOnBoot ?? config.app.composition === "oss";
}

function describeDrift({ skipped, unknown }: MigrationDrift): string {
  const lines = [
    `Migration drift: ${APPLIED_TABLE} does not match the migrations journal. No migration was applied.`,
  ];
  if (skipped.length > 0) {
    lines.push(
      "Pending migrations older than the newest applied one. drizzle would skip them silently:",
      ...skipped.map((entry) => `  - ${entry.tag} (when ${entry.when})`),
    );
  }
  if (unknown.length > 0) {
    lines.push(
      "Applied migrations that are not in the journal. Each is a migration of another branch, or a migration file edited after it was applied:",
      ...unknown.map(
        (row) => `  - id ${row.id}, hash ${row.hash.slice(0, 12)}, created_at ${row.createdAt}`,
      ),
    );
  }
  lines.push(
    "To fix: for each unknown row, revert the schema changes of its migration and delete the row from " +
      `${APPLIED_TABLE} (for an edited file, restore the file instead). For a skipped migration with ` +
      "no unknown row, give it a journal `when` newer than every applied one. Then run the migrations again.",
  );
  return lines.join("\n");
}

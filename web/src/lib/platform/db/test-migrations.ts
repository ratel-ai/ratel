import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The open-source migrations, next to this file, so the test runner's cwd does not matter. */
export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");

/**
 * Not a core table: the edition's identity module owns `organizations`. Fixtures copied from
 * upstream still insert a row before their projects, so tests get a minimal one.
 */
const ORGANIZATIONS_FIXTURE_SQL = `create table organizations (
  id uuid primary key, name text not null, slug text not null unique
)`;

/**
 * The edition's monthly event counter, which the core does not store. The ingest queue tests count
 * in this table. It is here because a database is not used again after a test that creates a table.
 */
export const USAGE_TABLE = "test_event_usage";
export const USAGE_FIXTURE_SQL = `create table ${USAGE_TABLE} (n integer not null)`;

/**
 * What a test database runs: every migration, then the fixtures. Apart from `test-support.ts`,
 * which registers test hooks, so a script can read it too.
 */
export function testDatabaseStatements(): string[] {
  const migrations = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
  return [...migrations, ORGANIZATIONS_FIXTURE_SQL, USAGE_FIXTURE_SQL];
}

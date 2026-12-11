import { afterEach, beforeEach } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgTable, text, uuid } from "drizzle-orm/pg-core";
import { testDatabases } from "./test-databases";
import { MIGRATIONS_DIR, testDatabaseStatements } from "./test-migrations";
import { migratedSnapshot } from "./test-snapshot";

// Integration tests run against an in-process PGlite. Replaying every migration on a fresh
// database dominates wall-clock, so `pretest` migrates once and writes the snapshot to a file
// (`test-snapshot.ts`). With no file (one test file run alone), the process makes it.
//
// Each process loads the snapshot once. Each test then gets that database, reset, so that no test
// sees what another one did (`test-databases.ts`).
//
// A `loadDataDir` PGlite keeps a handle open that a no-arg one does not, so the runner will not
// exit on its own once a file has used this. The `test` script runs with `--test-force-exit`,
// which fires only after all tests finish and so cannot mask a hanging test.
//
// Each database holds a few hundred MB until it is closed. So a database that a test (or its
// `beforeEach`) opens is given back when that test ends. A database opened at the top of a file or
// in `before` is shared by the tests and stays open until the process exits.
const databases = testDatabases(async () => {
  snapshot ??= migratedSnapshot(testDatabaseStatements());
  return new PGlite({ loadDataDir: await snapshot });
});

let snapshot: Promise<Blob> | undefined;

/** The databases of each running test, innermost test last: tests nest, so their scopes do too. */
const openedByTest: PGlite[][] = [];

beforeEach(() => {
  openedByTest.push([]);
});

afterEach(async () => {
  await Promise.all((openedByTest.pop() ?? []).map((client) => client.close()));
});

/** Re-exported for the tests that replay the migrations themselves. */
export { MIGRATIONS_DIR };

/** The fixture table of `test-migrations.ts`. */
export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
});

/**
 * A migrated, otherwise-empty PGlite. No other test has it, and it holds nothing of the tests
 * before. It may be a used database after a reset: a test that changes the schema says so with
 * `createFreshPGlite()`.
 */
export async function createMigratedPGlite(): Promise<PGlite> {
  return closedWithItsTest(await databases.open());
}

/**
 * The opt-out: a migrated PGlite that is loaded for this test and not used again. It costs about
 * 0.6 s. Use it in a test that changes the schema, or that needs a server that did nothing before.
 */
export async function createFreshPGlite(): Promise<PGlite> {
  return closedWithItsTest(await databases.openFresh());
}

function closedWithItsTest(client: PGlite): PGlite {
  openedByTest.at(-1)?.push(client);
  return client;
}

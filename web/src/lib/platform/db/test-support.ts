import { afterEach, beforeEach } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgTable, text, uuid } from "drizzle-orm/pg-core";
import { MIGRATIONS_DIR, testDatabaseStatements } from "./test-migrations";
import { migratedSnapshot } from "./test-snapshot";

// Integration tests run against an in-process PGlite. Replaying every migration on a fresh
// database dominates wall-clock, so `pretest` migrates once and writes the snapshot to a file
// (`test-snapshot.ts`). Each process loads that file once and hands each test a freshly loaded,
// fully isolated copy. With no file (one test file run alone), the process makes it.
//
// A `loadDataDir` PGlite keeps a handle open that a no-arg one does not, so the runner will not
// exit on its own once a file has used this. The `test` script runs with `--test-force-exit`,
// which fires only after all tests finish and so cannot mask a hanging test.
//
// Each copy holds a few hundred MB until it is closed. A file that opened one per test and never
// closed it grew past 7 GB, more than a 2-CPU CI runner has. So a database that a test (or its
// `beforeEach`) opens is closed when that test ends. A database opened at the top of a file or in
// `before` is shared by the tests and stays open until the process exits.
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
 * A migrated, otherwise-empty PGlite. Each call returns a fully isolated database, closed when the
 * test that opened it ends.
 */
export async function createMigratedPGlite(): Promise<PGlite> {
  snapshot ??= migratedSnapshot(testDatabaseStatements());
  const client = new TestPGlite({ loadDataDir: await snapshot });
  openedByTest.at(-1)?.push(client);
  return client;
}

/** A test may still close its database itself: closing twice is not an error. */
class TestPGlite extends PGlite {
  override async close(): Promise<void> {
    if (!this.closed) await super.close();
  }
}

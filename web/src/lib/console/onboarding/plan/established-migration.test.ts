import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { SETUP_ESTABLISHED } from "@/lib/console/onboarding/plan/marks";
import { MIGRATIONS_DIR } from "@/lib/platform/db/test-support";

/** Migration `onboarding_setup_established`: on a database that ran each migration before it. */

const NAME = "_onboarding_setup_established";
const WITH_RUNS = "11111111-1111-4111-8111-111111111111";
const WITHOUT_RUNS = "22222222-2222-4222-8222-222222222222";

test("a project that has runs is set up, one that has none is not", async () => {
  const before = folderBefore(NAME);
  const client = new PGlite();
  try {
    await migrate(drizzle(client), { migrationsFolder: before });
    await client.exec(`
      insert into projects (id, organization_id, name, slug, trace_turns_built_through) values
        ('${WITH_RUNS}', '33333333-3333-4333-8333-333333333333', 'Runs', 'runs', now()),
        ('${WITHOUT_RUNS}', '33333333-3333-4333-8333-333333333333', 'No runs', 'no-runs', null);
    `);
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_DIR });
    const { rows } = await client.query("select project_id, step from onboarding_skipped_steps");
    assert.deepEqual(rows, [{ project_id: WITH_RUNS, step: SETUP_ESTABLISHED }]);
  } finally {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  }
});

/** The migrations folder as it was before the migration of this name. */
function folderBefore(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  const path = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(path, "utf8")) as { entries: Array<{ tag: string }> };
  const end = journal.entries.findIndex((entry) => entry.tag.endsWith(name));
  assert.ok(end > 0, name);
  journal.entries = journal.entries.slice(0, end);
  writeFileSync(path, JSON.stringify(journal));
  return dir;
}

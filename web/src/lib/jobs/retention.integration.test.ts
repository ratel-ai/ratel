import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createMigratedPGlite, MIGRATIONS_DIR } from "@/lib/platform/db/test-support";

const MIGRATION = "0134_install_defaults.sql";
const recorded = async (client: PGlite) =>
  (
    await client.query<{ value: string }>(
      "select value from install_defaults where key = 'data_retention'",
    )
  ).rows.map((row) => row.value);

test("D11: the migration records retention on for a database with no project (a new install)", async () => {
  assert.deepEqual(await recorded(await createMigratedPGlite()), ["on"]);
});

test("D11: the migration records retention off for a database upgraded with a project, once", async () => {
  const client = new PGlite();
  try {
    const before = readdirSync(MIGRATIONS_DIR)
      .filter((file) => file.endsWith(".sql") && file < MIGRATION)
      .sort();
    for (const file of before) await client.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    await client.exec(`
      create table organizations (id uuid primary key, name text not null, slug text not null unique);
      insert into organizations (id, name, slug) values ('00000000-0000-4000-8000-000000000001', 'Acme', 'acme');
      insert into projects (id, organization_id, name, slug)
        values ('11111111-1111-4111-8111-111111111111', '00000000-0000-4000-8000-000000000001', 'A', 'a');
    `);
    const migration = readFileSync(join(MIGRATIONS_DIR, MIGRATION), "utf8");
    await client.exec(migration);
    assert.deepEqual(await recorded(client), ["off"]);
    // The decision is made once: its insert again changes nothing.
    await client.exec(migration.slice(migration.indexOf("INSERT INTO")));
    await client.exec("delete from projects");
    await client.exec(migration.slice(migration.indexOf("INSERT INTO")));
    assert.deepEqual(await recorded(client), ["off"]);
  } finally {
    await client.close();
  }
});

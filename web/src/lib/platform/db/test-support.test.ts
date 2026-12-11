import assert from "node:assert/strict";
import { before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createFreshPGlite, createMigratedPGlite, organizations } from "./test-support";

/**
 * Each PGlite holds a few hundred MB until it is closed. A file that opens one per test and never
 * closes it grows past the 8 GB of a CI runner, so the helper closes what a test opened when that
 * test ends.
 */

let opened: PGlite;

before(async () => {
  opened = await createMigratedPGlite();
});

test("a database a test opens is closed when that test ends", async (t) => {
  let inner: PGlite | undefined;
  await t.test("opens a database", async () => {
    inner = await createMigratedPGlite();
    await inner.query("select 1");
  });
  assert.equal(inner?.closed, true);
});

test("a database a subtest opens is closed, and its parent's stays open", async (t) => {
  const outer = await createMigratedPGlite();
  await t.test("opens its own", async () => {
    await createMigratedPGlite();
  });
  assert.equal(outer.closed, false);
  await outer.query("select 1");
});

test("a database opened before the tests stays open for every test", async () => {
  assert.equal(opened.closed, false);
  await opened.query("select 1");
});

test("a test may close its database itself, before or after it ends", async (t) => {
  let inner: PGlite | undefined;
  await t.test("closes its own", async (sub) => {
    inner = await createMigratedPGlite();
    sub.after(() => inner?.close());
    await inner.close();
  });
  assert.equal(inner?.closed, true);
});

const ACME = { id: "00000000-0000-4000-8000-000000000001", name: "Acme", slug: "acme" };

test("a test does not see the rows of the test before it", async (t) => {
  for (const name of ["first", "second"]) {
    await t.test(name, async () => {
      const db = drizzle(await createMigratedPGlite());
      assert.deepEqual(await db.select().from(organizations), []);
      await db.insert(organizations).values(ACME);
      assert.equal((await db.select().from(organizations)).length, 1);
    });
  }
});

test("a fresh database did no work before the test that opens it", async (t) => {
  await t.test("writes a row", async () => {
    await drizzle(await createMigratedPGlite())
      .insert(organizations)
      .values(ACME);
  });
  const nextTransaction = async (client: PGlite) =>
    (await client.query("select pg_snapshot_xmax(pg_current_snapshot())::text as id")).rows;
  const fresh = await nextTransaction(await createFreshPGlite());
  assert.deepEqual(await nextTransaction(await createFreshPGlite()), fresh);
  assert.notDeepEqual(await nextTransaction(await createMigratedPGlite()), fresh);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { assertLocalPerfDatabase, perfDatabaseUrl } from "./database.mjs";

test("the perf database is ratel_perf beside DATABASE_URL, unless PERF_DATABASE_URL names one", () => {
  assert.equal(
    perfDatabaseUrl({ DATABASE_URL: "postgres://u:p@localhost:5433/ratel" }),
    "postgres://u:p@localhost:5433/ratel_perf",
  );
  assert.equal(
    perfDatabaseUrl({ PERF_DATABASE_URL: "postgres://localhost/x", DATABASE_URL: "nope" }),
    "postgres://localhost/x",
  );
});

test("baseline and compare refuse a perf database off this machine, as perf:seed does", async () => {
  await assertLocalPerfDatabase("postgres://u:p@localhost:5433/ratel_perf", {});
  await assert.rejects(
    assertLocalPerfDatabase("postgres://u:p@staging.example.com/ratel_perf", {}),
    /refusing to measure against the performance database: .*staging\.example\.com/,
  );
  await assert.rejects(
    assertLocalPerfDatabase("postgres://u:p@localhost/ratel_perf", { PGHOST: "db.example.com" }),
    /PGHOST/,
  );
});

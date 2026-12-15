import assert from "node:assert/strict";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  currentProjectWrites,
  guardProjectTransactions,
  withProjectWrites,
} from "@/lib/platform/db/project-writes";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const dialect = new PgDialect();

/** A database that records the statements of its transactions, in order. */
function recordingDb() {
  const statements: string[] = [];
  const tx = {
    execute: async (query: Parameters<PgDialect["sqlToQuery"]>[0]) => {
      const { sql, params } = dialect.sqlToQuery(query);
      statements.push(`${sql} ${JSON.stringify(params)}`);
    },
  };
  const db = {
    transaction: async <T>(run: (handle: typeof tx) => Promise<T>) => run(tx),
  };
  return { db, tx, statements };
}

test("inside a job's writes, a transaction takes its project row in key-share mode first", async () => {
  const { db, statements } = recordingDb();
  const guarded = guardProjectTransactions(db);
  await withProjectWrites(PROJECT, () =>
    guarded.transaction(async () => {
      statements.push("work");
    }),
  );
  assert.deepEqual(statements, [
    `select 1 from projects where id = $1::uuid for key share ["${PROJECT}"]`,
    "work",
  ]);
});

test("outside a job's writes, a transaction is as before", async () => {
  const { db, statements } = recordingDb();
  const guarded = guardProjectTransactions(db);
  await guarded.transaction(async () => {
    statements.push("work");
  });
  assert.deepEqual(statements, ["work"]);
  assert.equal(currentProjectWrites(), undefined);
});

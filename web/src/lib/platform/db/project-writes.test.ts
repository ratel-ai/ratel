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

const LOCK = `select 1 from projects where id = $1::uuid for key share ["${PROJECT}"]`;

/**
 * A database that records the statements of its transactions, in order. Each lock of the
 * project row finds the row by the next entry of `found` (true when it runs out).
 */
function recordingDb(found: boolean[] = []) {
  const statements: string[] = [];
  const tx = {
    execute: async (query: Parameters<PgDialect["sqlToQuery"]>[0]) => {
      const { sql, params } = dialect.sqlToQuery(query);
      statements.push(`${sql} ${JSON.stringify(params)}`);
      return { rows: (found.shift() ?? true) ? [{ "?column?": 1 }] : [] };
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
  assert.deepEqual(statements, [LOCK, "work"]);
});

test("a project deleted and created again under the same id while the lock waited is locked again", async () => {
  // The seed's `replaceProject`: the lock waits on the deleted row and finds nothing; the
  // project is there again for the next statement.
  const { db, statements } = recordingDb([false, true]);
  const guarded = guardProjectTransactions(db);
  await withProjectWrites(PROJECT, () =>
    guarded.transaction(async () => {
      statements.push("work");
    }),
  );
  assert.deepEqual(statements, [LOCK, LOCK, "work"]);
});

test("a project that is gone is looked for twice, then the transaction runs as before", async () => {
  const { db, statements } = recordingDb([false, false]);
  const guarded = guardProjectTransactions(db);
  await withProjectWrites(PROJECT, () =>
    guarded.transaction(async () => {
      statements.push("work");
    }),
  );
  assert.deepEqual(statements, [LOCK, LOCK, "work"]);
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

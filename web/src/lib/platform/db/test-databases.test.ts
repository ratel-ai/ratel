import assert from "node:assert/strict";
import { afterEach, before, describe, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { testDatabases } from "./test-databases";

/**
 * A test gets a database that another test used. These tests leave one thing behind per way a test
 * can, then look at the next database: either the thing is gone, or the database is a new one.
 */

const SCHEMA = `
  create table parents (id int primary key, name text unique);
  create table children (id serial primary key, parent_id int not null references parents (id));
  create table audit (note text);
  create function audit_parent() returns trigger language plpgsql as
    $$ begin insert into audit values (new.name); return new; end $$;
  create trigger audit_parent after insert on parents for each row execute function audit_parent();
  create table settings (key text primary key, value text);
  insert into settings values ('seeded', 'yes');
`;
const ROWS = `insert into parents values (1, 'a'); insert into children (parent_id) values (1), (1);`;

let snapshot: Blob;

/** What a test reads of a database that no test used. Each one comes from the same snapshot. */
let newState: Awaited<ReturnType<typeof visibleState>>;

/**
 * What the running test loaded. Each one holds about 200 MB until it is closed, and this file loads
 * more than 50: left open, they need more memory than a small CI runner has.
 */
const loaded: PGlite[] = [];

before(async () => {
  const client = new PGlite();
  await client.exec(SCHEMA);
  snapshot = await client.dumpDataDir("none");
  await client.close();
  const fresh = await counted().databases.openFresh();
  newState = await visibleState(fresh);
  await fresh.close();
});

afterEach(async () => {
  const open = loaded.splice(0).filter((client) => !client.closed);
  await Promise.all(open.map((client) => client.close()));
});

/** The databases under test, and how many of them were loaded from the snapshot. */
function counted() {
  const count = { loads: 0 };
  const databases = testDatabases(async () => {
    count.loads++;
    const client = new PGlite({ loadDataDir: snapshot });
    loaded.push(client);
    return client;
  });
  return { databases, count };
}

/** One database, used by `use` and closed, then the database that the next test gets. */
async function nextAfter(use: (client: PGlite) => Promise<unknown>) {
  const { databases, count } = counted();
  const client = await databases.open();
  await use(client);
  await client.close();
  return { next: await databases.open(), count, databases };
}

/** All that a test can read of a database: rows, sequences, settings, locks, schema, statistics. */
async function visibleState(client: PGlite) {
  const read = async (sql: string) => (await client.query(sql)).rows;
  return {
    parents: await read("select * from parents"),
    children: await read("select * from children"),
    audit: await read("select * from audit"),
    settings: await read("select * from settings"),
    sequences: await read("select sequencename, last_value from pg_sequences"),
    // The first function call loads plpgsql, which then lists its own settings.
    parameters: await read(
      "select name, setting from pg_settings where name not like 'plpgsql.%' order by name",
    ),
    session: await read("select current_user, session_user, current_schemas(true)::text"),
    locks: await read("select * from pg_locks where locktype = 'advisory'"),
    channels: await read("select pg_listening_channels()"),
    prepared: await read("select name from pg_prepared_statements where name <> ''"),
    relations: await read(
      "select oid, relname, relkind, relhastriggers, relpages, reltuples, pg_relation_size(oid) from pg_class where oid >= 16384 order by oid",
    ),
    statistics: await read("select count(*) from pg_statistic where starelid >= 16384"),
  };
}

describe("a database that was used before looks like a new one", () => {
  const leftovers: Record<string, (client: PGlite) => Promise<unknown>> = {
    "rows of tables that reference each other": (client) => client.exec(ROWS),
    "rows that were deleted again": (client) => client.exec(`${ROWS} delete from children;`),
    "a rolled back transaction": (client) => client.exec(`begin; ${ROWS} rollback;`),
    "an open transaction": (client) => client.exec(`begin; ${ROWS}`),
    "a failed transaction": async (client) => {
      await client.exec(`begin; ${ROWS}`);
      await assert.rejects(client.query("select * from missing"));
    },
    "a moved sequence": (client) => client.query("select setval('children_id_seq', 500)"),
    "session settings": (client) =>
      client.exec(
        "set search_path to pg_catalog; set timezone to 'Asia/Tokyo'; set role pg_monitor",
      ),
    "an advisory lock": (client) => client.query("select pg_advisory_lock(7)"),
    "a prepared statement": (client) => client.exec("prepare leftover as select 1"),
    "triggers turned off in the session": (client) =>
      client.exec(`set session_replication_role to replica; ${ROWS}`),
  };
  for (const [what, leave] of Object.entries(leftovers)) {
    test(`after ${what}`, async () => {
      const { next, count } = await nextAfter(leave);
      assert.equal(count.loads, 1, "the database is reused");
      assert.deepEqual(await visibleState(next), newState);
    });
  }

  test("its constraints and triggers still work", async () => {
    const { next } = await nextAfter((client) => client.exec(ROWS));
    await next.exec(ROWS);
    assert.deepEqual((await next.query("select note from audit")).rows, [{ note: "a" }]);
    assert.deepEqual((await next.query("select id from children order by id")).rows, [
      { id: 1 },
      { id: 2 },
    ]);
    await assert.rejects(next.exec("insert into children (parent_id) values (9)"), /foreign key/);
  });
});

describe("a database that cannot be cleaned is not used again", () => {
  const changes: Record<string, string> = {
    "a new table": "create table extra (id int)",
    "a temporary table": "create temp table extra (id int)",
    "a dropped table": "drop table audit cascade",
    "a renamed column": "alter table audit rename column note to gone",
    "a new trigger":
      "create trigger again after insert on audit for each row execute function audit_parent()",
    "a replaced function":
      "create or replace function audit_parent() returns trigger language plpgsql as $$ begin return null; end $$",
    "a disabled trigger": "alter table parents disable trigger audit_parent",
    "a new role": "create role extra",
    "a setting of the role": "alter role postgres set work_mem to '1MB'",
    "a changed row of the migrations": "update settings set value = 'no'",
    "a deleted row of the migrations": "delete from settings",
    "new planner statistics": `${ROWS} analyze parents`,
  };
  for (const [what, sql] of Object.entries(changes)) {
    test(`after ${what}`, async () => {
      const { next, count } = await nextAfter((client) => client.exec(sql));
      assert.equal(count.loads, 2, "the database is a new one");
      assert.deepEqual(await visibleState(next), newState);
    });
  }

  test("after a listener", async () => {
    const { count } = await nextAfter((client) => client.listen("channel", () => {}));
    assert.equal(count.loads, 2);
  });
});

describe("a test holds its own database", () => {
  test("two open at the same time do not share rows", async () => {
    const { databases } = counted();
    const [one, two] = await Promise.all([databases.open(), databases.open()]);
    await one.exec(ROWS);
    assert.deepEqual((await two.query("select * from parents")).rows, []);
  });

  test("work that a test left behind cannot write to the database of the next test", async () => {
    let late: PGlite | undefined;
    const { next, count } = await nextAfter(async (client) => {
      late = client;
    });
    assert.equal(count.loads, 1);
    assert.equal(late?.closed, true);
    await assert.rejects(async () => late?.exec(ROWS), /PGlite is closed/);
    assert.deepEqual((await next.query("select * from parents")).rows, []);
  });

  test("closing waits for a transaction that still runs, so it cannot write to the next test", async () => {
    const { databases, count } = counted();
    const client = await databases.open();
    let finish = () => {};
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const running = client.transaction(async (tx) => {
      await held;
      await tx.query("insert into parents values (1, 'late')");
    });
    const closing = client.close();
    finish();
    await Promise.all([closing, running]);
    const next = await databases.open();
    assert.equal(count.loads, 1);
    assert.deepEqual((await next.query("select * from parents")).rows, []);
  });

  test("a method that a test replaces is back for the next test", async () => {
    const { next } = await nextAfter(async (client) => {
      client.query = () => Promise.reject(new Error("replaced"));
      await assert.rejects(client.query("select 1"), /replaced/);
    });
    assert.deepEqual((await next.query("select 1 as one")).rows, [{ one: 1 }]);
  });

  test("closing twice is not an error, and gives the database back once", async () => {
    const { next, databases } = await nextAfter(async (client) => {
      await client.close();
    });
    const other = await databases.open();
    await next.exec(ROWS);
    assert.deepEqual((await other.query("select * from parents")).rows, []);
  });

  test("a fresh database was never used, and is not used again", async () => {
    const { databases, count } = counted();
    await (await databases.open()).close();
    await (await databases.openFresh()).close();
    assert.equal(count.loads, 2);
    await databases.open();
    assert.equal(count.loads, 2, "the first database is the one in reserve");
  });

  test("it is a PGlite", async () => {
    const { databases } = counted();
    const client = await databases.open();
    assert.ok(client instanceof PGlite);
    assert.equal(client.closed, false);
    assert.equal(client.ready, true);
    assert.deepEqual((await client.sql`select ${1}::int as one`).rows, [{ one: 1 }]);
  });
});

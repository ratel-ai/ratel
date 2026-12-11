import type { PGlite } from "@electric-sql/pglite";

// To load a migrated database costs about 0.6 s, and to clean a used one about 20 ms. So a test
// gives its database back, and the next test of the same process gets it after a reset. The reset
// undoes what tests do (rows, sequences, session state). It does not undo a change of the schema:
// it finds such a change, and the next test gets a new database.
//
// This module knows no migrations: an edition passes its own `load`.

export type TestDatabases = {
  /** A database that looks new: a reset one when there is one. `close()` gives it back. */
  open(): Promise<PGlite>;
  /** A database that no test used before. `close()` closes it. */
  openFresh(): Promise<PGlite>;
};

/** Where a sequence is: its next value is `next`, or the one after it when `called`. */
type Sequence = { oid: number; next: string; called: boolean };

type Statistics = { oid: number; relpages: number; reltuples: number };

/** What a new database looks like, so a reset can compare. All of them come from one snapshot. */
type Baseline = {
  /** The first transaction id that the migrations did not use. */
  nextXid: string;
  /** The tables that the migrations left empty. A test may write to them. */
  emptyTables: number[];
  /** The tables that must not change: the system catalogs, and the tables with migrated rows. */
  fixedTables: string[];
  sequences: Sequence[];
  statistics: Statistics[];
  fingerprint: string;
};

/** The databases of one process. `load` opens a new one, always from the same snapshot. */
export function testDatabases(load: () => Promise<PGlite>): TestDatabases {
  const used: PGlite[] = [];
  let baseline: Promise<Baseline> | undefined;

  return {
    async open() {
      const candidate = used.pop();
      if (candidate && baseline) {
        if (await reset(candidate, await baseline)) return lend(candidate, used);
        // biome-ignore lint/suspicious/noConsole: for the test log; no logger runs here
        console.log("[test-db] a test changed the schema or its statistics: open a fresh database");
        await candidate.close();
      }
      const database = await load();
      baseline ??= readBaseline(database);
      await baseline;
      return lend(database, used);
    },
    async openFresh() {
      return lend(await load());
    },
  };
}

/**
 * The PGlite that one test sees: every method goes to `database` until the test closes it. After
 * that it rejects all work, so a promise that a test left behind cannot write to the database of
 * the next test. What a test replaces on it (`client.query = …`) ends with it too.
 */
function lend(database: PGlite, used?: PGlite[]): PGlite {
  const methods = methodsOf(database);
  let closed = false;
  const running = new Set<Promise<unknown>>();
  let reusable = used !== undefined;

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    // PGlite's own `close` waits for the running work too.
    await Promise.allSettled(running);
    if (reusable) used?.push(database);
    else await database.close();
  }

  function call(name: string, args: unknown[]): unknown {
    if (closed) throw new Error("PGlite is closed");
    // PGlite keeps its listeners in memory, where no SQL removes them.
    if (name === "listen" || name === "onNotification") reusable = false;
    const result = methods[name]?.apply(database, args);
    if (result instanceof Promise) {
      running.add(result);
      const done = () => running.delete(result);
      result.then(done, done);
    }
    return result;
  }

  const lent: PGlite = Object.create(Object.getPrototypeOf(database));
  for (const name of Object.getOwnPropertyNames(database)) {
    Object.defineProperty(lent, name, {
      configurable: true,
      get: () => database[name as keyof PGlite],
    });
  }
  for (const name of Object.keys(methods)) {
    Object.defineProperty(lent, name, {
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => call(name, args),
    });
  }
  Object.defineProperties(lent, {
    close: { configurable: true, writable: true, value: close },
    [Symbol.asyncDispose]: { configurable: true, writable: true, value: close },
    closed: { configurable: true, get: () => closed },
    ready: { configurable: true, get: () => !closed && database.ready },
    Module: { configurable: true, get: () => database.Module },
  });
  return lent;
}

/** Make a used database look new. False when that is not possible: then it must not be used. */
async function reset(database: PGlite, baseline: Baseline): Promise<boolean> {
  try {
    await database.exec("rollback");
    await database.exec("discard all");
    await emptyWrittenTables(database, baseline);
    await restoreStatistics(database, baseline);
    await restoreSequences(database, baseline);
    return (await fingerprint(database, baseline)) === baseline.fingerprint;
  } catch {
    // A change of the schema can break a step (a dropped table). A new database replaces it.
    return false;
  }
}

/**
 * Truncate the tables that have pages: an insert gives a table its first one, also when it is
 * rolled back. `truncate` gives a table and its indexes new files, as small as the ones of a new table.
 *
 * It refuses a table that a foreign key points at, unless it truncates each table that points at it
 * too. For `projects` that is most of the schema, and 120 ms. The check reads `relhastriggers`, so
 * that is off for these statements. It is safe because every table with rows is in the list.
 */
async function emptyWrittenTables(database: PGlite, { emptyTables }: Baseline): Promise<void> {
  const { rows } = await database.query<{ oid: number; name: string; triggers: boolean }>(
    `select oid::int, oid::regclass::text as name, relhastriggers as triggers from pg_class
     where oid = any($1::oid[]) and pg_relation_size(oid) > 0`,
    [emptyTables],
  );
  if (rows.length === 0) return;
  const withTriggers = rows.filter((row) => row.triggers).map((row) => row.oid);
  const setTriggers = (on: boolean) =>
    `update pg_class set relhastriggers = ${on} where oid = any('{${withTriggers}}'::oid[]);`;
  await database.exec(`begin;
    ${setTriggers(false)}
    truncate ${rows.map((row) => row.name).join(", ")};
    ${setTriggers(true)}
    commit;`);
}

/** The sizes that the planner knows: `truncate` and `vacuum` set others than the migrations do. */
async function restoreStatistics(database: PGlite, { statistics }: Baseline): Promise<void> {
  await database.query(
    `update pg_class c set relpages = b.relpages, reltuples = b.reltuples
     from json_to_recordset($1) as b (oid int, relpages int, reltuples real)
     where c.oid = b.oid and (c.relpages, c.reltuples) is distinct from (b.relpages, b.reltuples)`,
    [JSON.stringify(statistics)],
  );
}

/** `setval` keeps the file of the sequence, so it is no change of the schema. */
async function restoreSequences(database: PGlite, { sequences }: Baseline): Promise<void> {
  const moved = await database.query<Sequence>(
    `${SEQUENCES} except select * from
    json_to_recordset($1) as baseline (oid int, "next" text, called boolean)`,
    [JSON.stringify(sequences)],
  );
  for (const { oid } of moved.rows) {
    const start = sequences.find((sequence) => sequence.oid === oid);
    await database.query("select setval($1::oid, $2, $3)", [oid, start?.next, start?.called]);
  }
}

async function readBaseline(database: PGlite): Promise<Baseline> {
  const { rows } = await database.query<{ name: string; oid: number; empty: boolean }>(
    `select oid::regclass::text as name, oid::int, pg_relation_size(oid) = 0 as empty
     from pg_class where relkind = 'r' and oid >= ${FIRST_USER_OID}`,
  );
  const catalogs = await database.query<{ name: string }>(
    `select oid::regclass::text as name from pg_class
     where relkind = 'r' and oid < ${FIRST_USER_OID} and relname <> 'pg_class'`,
  );
  const xid = await database.query<{ next: string }>(
    "select pg_snapshot_xmax(pg_current_snapshot())::text as next",
  );
  const sequences = await database.query<Sequence>(SEQUENCES);
  const statistics = await database.query<Statistics>(
    `select oid::int, relpages, reltuples from pg_class where oid >= ${FIRST_USER_OID}`,
  );
  const found = {
    nextXid: xid.rows[0]?.next ?? "",
    emptyTables: rows.filter((row) => row.empty).map((row) => row.oid),
    sequences: sequences.rows,
    statistics: statistics.rows,
    fixedTables: [...catalogs.rows, ...rows.filter((row) => !row.empty)].map((row) => row.name),
  };
  return { ...found, fingerprint: await fingerprint(database, found) };
}

/** The first object id that Postgres gives to an object that is not its own. */
const FIRST_USER_OID = 16384;

const SEQUENCES = `select seqrelid::int as oid,
  coalesce(pg_sequence_last_value(seqrelid), seqstart)::text as "next",
  pg_sequence_last_value(seqrelid) is not null as called from pg_sequence`;

/**
 * Equal for two databases with the same schema and the same migrated rows. A catalog row that a
 * test wrote has a transaction id after the migrations, and a deleted one changes the count.
 * `pg_class` is compared by content, because `truncate` writes to it.
 */
async function fingerprint(
  database: PGlite,
  { nextXid, fixedTables }: Pick<Baseline, "nextXid" | "fixedTables">,
): Promise<string> {
  const counts = fixedTables.map(
    (name) =>
      `select count(*) as total, count(*) filter (where age(xmin) <= age('${nextXid}'::xid)) as written from ${name}`,
  );
  const { rows } = await database.query(
    `select
       (select array_agg(total || ':' || written) from (${counts.join(" union all ")}) c) as fixed,
       (select md5(string_agg(concat_ws(' ', oid, relname, relnamespace, relowner, relkind, relnatts,
          relchecks, relhasindex, relhasrules, relhastriggers, relrowsecurity, relforcerowsecurity,
          relpages, reltuples, reloptions, relacl), ',' order by oid)) from pg_class
        where oid >= ${FIRST_USER_OID}) as relations`,
  );
  return JSON.stringify(rows);
}

/** Every method of the class and of the classes it extends, bound to nothing yet. */
function methodsOf(database: PGlite): Record<string, (...args: unknown[]) => unknown> {
  const methods: Record<string, (...args: unknown[]) => unknown> = {};
  let prototype = Object.getPrototypeOf(database);
  while (prototype && prototype !== Object.prototype) {
    for (const [name, property] of Object.entries(Object.getOwnPropertyDescriptors(prototype))) {
      if (name === "constructor" || name in methods) continue;
      if (typeof property.value === "function") methods[name] = property.value;
    }
    prototype = Object.getPrototypeOf(prototype);
  }
  return methods;
}

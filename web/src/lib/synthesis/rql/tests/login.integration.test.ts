import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { runMigrations } from "@/lib/platform/db/migrate";
import { detectRqlLogin } from "@/lib/platform/db/rql-pool";
import { MIGRATIONS_DIR } from "@/lib/platform/db/test-support";
import { createPgRqlExecutor, type RqlPool, type RqlPoolClient } from "../adapters/pg-executor";
import type { RqlExecutor } from "../ports/executor";
import { pglitePool } from "./test-support";

/**
 * What the database holds for each login of RQL (the RQL README, "The login of RQL"). The owner
 * login is the default. A login of its own, a member of `ratel_rql` only, has no way to the owner
 * role. When the role cannot run `set_config`, a statement cannot change its role or its project.
 * Every test runs on PGlite, where `SET SESSION AUTHORIZATION` stands for the login. With
 * `RQL_TEST_DATABASE_URL` (a superuser of an empty Postgres, which the file migrates) every test
 * runs on Postgres too, with a real login.
 */

type TestPool = RqlPool & { end(): Promise<void> };

interface Backend {
  name: string;
  /** The pool of the owner, and the pool of the login `login` on the same database. */
  pools(login: string): Promise<{ owner: TestPool; dedicated: TestPool }>;
}

const SET_CONFIG = "pg_catalog.set_config(text, text, boolean)";
const DENIED = "42501";

const BACKENDS: Backend[] = [
  { name: "pglite", pools: pglitePools },
  ...(process.env.RQL_TEST_DATABASE_URL ? [{ name: "postgres", pools: postgresPools }] : []),
];

for (const backend of BACKENDS) {
  describe(`the login of RQL on ${backend.name}`, () => {
    const login = `rql_login_${randomUUID().slice(0, 8)}`;
    const a = { project: randomUUID(), trace: `a-${randomUUID()}` };
    const b = { project: randomUUID(), trace: `b-${randomUUID()}` };
    let owner: TestPool;
    let dedicated: TestPool;
    let ownerRole: string;
    let executor: RqlExecutor;

    before(async () => {
      ({ owner, dedicated } = await backend.pools(login));
      await onClient(owner, async (query) => {
        ownerRole = ((await query("select current_user")).rows as string[][])[0][0];
        for (const { project, trace } of [a, b]) {
          await query(
            "insert into projects (id, organization_id, name, slug) values ($1, $2, $3, $3)",
            [project, randomUUID(), `p-${project}`],
          );
          await query(
            `insert into otel_trace_summaries (project_id, trace_id, started_at, duration_ms,
               has_error, input_tokens, output_tokens, cost_usd, models, spans_max_received_at)
             values ($1, $2, now(), 1, false, 1, 1, 0.1, '{m}', now())`,
            [project, trace],
          );
        }
      });
      executor = createPgRqlExecutor(dedicated);
    });
    after(async () => {
      await onClient(owner, async (query) => {
        await query(`grant execute on function ${SET_CONFIG} to public`);
      });
      await dedicated.end();
      await onClient(owner, (query) => query(`drop role if exists ${login}`));
      await owner.end();
    });

    const raw = (project: string, sql: string) =>
      executor.execute({
        projectId: project,
        sql,
        params: [],
        timeoutMs: 10_000,
        maxBytes: 1_000_000,
        maxRowBytes: 10_000,
        maxHeldBytes: 2_000_000,
      });

    test("the owner login is named as the owner, and the login of its own as dedicated", async () => {
      const asOwner = await onClient(owner, (query) => detectRqlLogin({ query }));
      assert.equal(asOwner.dedicated, false);
      assert.equal(asOwner.settingsFixed, false);
      const asLogin = await onClient(dedicated, (query) => detectRqlLogin({ query }));
      assert.deepEqual(asLogin, { login, dedicated: true, settingsFixed: false });
    });

    test("a run of the dedicated login reads the rows of its project", async () => {
      assert.deepEqual(await raw(a.project, "select trace_id from rql.traces"), [[a.trace]]);
    });

    test("the dedicated login reads no base table, in the role and out of it", async () => {
      await assert.rejects(
        raw(a.project, "select trace_id from public.otel_trace_summaries"),
        (error: { code?: string }) => error.code === DENIED,
      );
      await onClient(dedicated, async (query) => {
        await query("begin read only");
        await query("set local role ratel_rql");
        await query("reset role");
        await assert.rejects(
          query("select trace_id from public.otel_trace_summaries"),
          (error: { code?: string }) => error.code === DENIED,
        );
        await query("rollback");
      });
    });

    test("the dedicated login cannot take the owner role, by a statement or by set_config", async () => {
      await onClient(dedicated, async (query) => {
        await query("begin read only");
        await query("set local role ratel_rql");
        await assert.rejects(
          query(`set local role "${ownerRole}"`),
          (error: { code?: string }) => error.code === DENIED,
        );
        await query("rollback");
      });
      await assert.rejects(
        raw(a.project, `select set_config('role', '${ownerRole}', true)`),
        (error: { code?: string }) => error.code === DENIED,
      );
      // The run that failed left nothing behind: the next one reads as the role again.
      assert.deepEqual(await raw(a.project, "select trace_id from rql.traces"), [[a.trace]]);
    });

    test("with set_config out of the role's reach, a statement cannot change its project", async () => {
      await onClient(owner, async (query) => {
        await query(`revoke execute on function ${SET_CONFIG} from public`);
        await query(`grant execute on function ${SET_CONFIG} to "${ownerRole}"`);
      });
      const detected = await onClient(dedicated, (query) => detectRqlLogin({ query }));
      assert.deepEqual(detected, { login, dedicated: true, settingsFixed: true });
      // The runner still sets the project and the timeout of each run.
      assert.deepEqual(await raw(a.project, "select trace_id from rql.traces"), [[a.trace]]);
      for (const sql of [
        `select set_config('rql.project_id', '${b.project}', true), (select min(trace_id) from rql.traces)`,
        `select t.trace_id from (select set_config('rql.project_id', '${b.project}', true) x offset 0) s
           cross join lateral (select trace_id from rql.traces where s.x is not null) t`,
        `select set_config('role', '${ownerRole}', true)`,
      ]) {
        await assert.rejects(
          raw(a.project, sql),
          (error: { code?: string }) => error.code === DENIED,
          sql,
        );
      }
      assert.deepEqual(await raw(a.project, "select trace_id from rql.traces"), [[a.trace]]);
      assert.deepEqual(await raw(b.project, "select trace_id from rql.traces"), [[b.trace]]);
      // The same holds for a statement of the owner login: it runs as the role.
      await assert.rejects(
        createPgRqlExecutor(owner).execute({
          projectId: a.project,
          sql: `select set_config('role', '${ownerRole}', true)`,
          params: [],
          timeoutMs: 10_000,
          maxBytes: 1_000_000,
          maxRowBytes: 10_000,
          maxHeldBytes: 2_000_000,
        }),
        (error: { code?: string }) => error.code === DENIED,
      );
    });

    test("a session lock taken in a run is gone when the run ends", async () => {
      const key = 4_000_000 + Math.floor(Math.random() * 1_000_000);
      const run = createPgRqlExecutor(owner);
      const [[taken]] = (await run.execute({
        projectId: a.project,
        sql: `select pg_try_advisory_lock(${key})`,
        params: [],
        timeoutMs: 10_000,
        maxBytes: 1_000_000,
        maxRowBytes: 10_000,
        maxHeldBytes: 2_000_000,
      })) as [[boolean]];
      assert.equal(taken, true);
      const held = await onClient(owner, async (query) => {
        const { rows } = await query(
          "select count(*)::int from pg_locks where locktype = 'advisory' and objid = $1",
          [key],
        );
        return (rows as number[][])[0][0];
      });
      assert.equal(held, 0, "the lock is still on the connection of the run");
    });
  });
}

type Query = (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;

/** One connection of the pool, with rows as arrays. */
async function onClient<T>(pool: RqlPool, work: (query: Query) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    return await work((text, values) =>
      client.query({ text, rowMode: "array", ...(values ? { values } : {}) }),
    );
  } finally {
    client.release();
  }
}

const CREATE_LOGIN = (login: string) =>
  `create role ${login} login password 'rql-test' nosuperuser nocreatedb nocreaterole noinherit`;

/**
 * PGlite has one session and no login. `SET SESSION AUTHORIZATION` gives each connection of the
 * dedicated pool the session user a login of that role has, and gives the session back to the
 * owner when the connection is released.
 */
async function pglitePools(login: string): Promise<{ owner: TestPool; dedicated: TestPool }> {
  const owner = await pglitePool();
  const ownerRole = await onClient(owner, async (query) => {
    await query(CREATE_LOGIN(login));
    await query(`grant ratel_rql to ${login}`);
    return ((await query("select current_user")).rows as string[][])[0][0];
  });
  const dedicated: TestPool = {
    async connect() {
      const client = await owner.connect();
      await client.query({ text: `set session authorization ${login}` });
      const back: RqlPoolClient = {
        query: (query) => client.query(query),
        release: (destroy) => {
          void client
            .query({ text: `set session authorization "${ownerRole}"` })
            .finally(() => client.release(destroy));
        },
      };
      return back;
    },
    // The owner pool closes the one PGlite.
    end: async () => {},
  };
  return { owner, dedicated };
}

let migrated: Promise<void> | undefined;

/** The pools on the Postgres of RQL_TEST_DATABASE_URL: its superuser, and a real login. */
async function postgresPools(login: string): Promise<{ owner: TestPool; dedicated: TestPool }> {
  const url = process.env.RQL_TEST_DATABASE_URL as string;
  migrated ??= runMigrations({ url, migrationsFolder: MIGRATIONS_DIR, sslMode: "disable" });
  await migrated;
  const owner = new Pool({ connectionString: url, max: 4 }) as unknown as TestPool;
  await onClient(owner, async (query) => {
    await query(CREATE_LOGIN(login));
    await query(`grant ratel_rql to ${login}`);
  });
  const loginUrl = new URL(url);
  loginUrl.username = login;
  loginUrl.password = "rql-test";
  const dedicated = new Pool({ connectionString: loginUrl.href, max: 4 }) as unknown as TestPool;
  return { owner, dedicated };
}

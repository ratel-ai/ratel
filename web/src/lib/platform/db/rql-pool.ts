import { Pool, type PoolConfig } from "pg";
import { type Config, getConfig } from "@/config";
import { attachPoolErrorHandler, sslConfig } from "@/lib/platform/db/client";
import { hardenPoolClients, poolConfig } from "@/lib/platform/db/pool";
import { getLogger } from "@/lib/platform/logger";

/**
 * The pool RQL queries run on: separate from the primary pool of `client.ts`, so a burst of RQL
 * queries can wait for one of its few connections but never takes one that ingest or a page needs.
 * The url is `database.rqlUrl` (RQL_DATABASE_URL), else `database.url` (DATABASE_URL).
 */

/**
 * The connections of the RQL pool, for all organizations together: more than the places one
 * organization holds on all its projects and paths (`RQL_PLACES_PER_ORGANIZATION` of
 * `synthesis/rql/run.ts`: 6 for the console and `run_rql`, 1 for alerts), so one organization
 * never holds every connection. A run takes its place before it connects, so it waits here only
 * for a connection to open.
 */
export const RQL_POOL_MAX = 8;

/**
 * The longest wait of an RQL run for its connection, when the connect timeout of the database
 * (`DATABASE_CONNECT_TIMEOUT_MS`) is longer. A run that waits past it gets `rql_busy`. The
 * timeout of the query starts after this wait.
 */
export const RQL_CONNECT_WAIT_MS = 5_000;

/** The role of migration 0057_rql_views: the role every RQL query runs as. */
const RQL_ROLE = "ratel_rql";

/**
 * Who the RQL pool logs in as, and what the database holds for that login (the RQL README, "The
 * login of RQL").
 */
export interface RqlLogin {
  login: string;
  /**
   * The login is a role of its own: not a superuser, no member of the role that owns the `rql`
   * views or of any role but `ratel_rql`, and with no read of a table of `public`. A query cannot
   * leave `ratel_rql` for a role that reads a base table.
   */
  dedicated: boolean;
  /** `ratel_rql` cannot run `set_config`: a statement cannot change its role or its project. */
  settingsFixed: boolean;
}

/** Makes the pool; `new Pool` in production, a fake in tests. */
export type RqlPoolFactory<P extends Pick<Pool, "on">> = (config: PoolConfig) => P;

const logger = getLogger("db.rql");
let _pool: Pool | undefined;

/** The lazily opened RQL pool. Throws when neither RQL_DATABASE_URL nor DATABASE_URL is set. */
export function getRqlPool(): Pool {
  if (!_pool) {
    const pool = createRqlPool(getConfig(), (config) => new Pool(config));
    _pool = pool;
    // One line when the pool opens: which login RQL has, and what the database holds for it.
    void logRqlLogin({ query: (text) => pool.query({ text, rowMode: "array" }) }, logger);
  }
  return _pool;
}

/** A new pool on the RQL url, with the timeouts of the primary pool and `RQL_POOL_MAX` clients. */
export function createRqlPool<P extends Pick<Pool, "on">>(
  config: Pick<Config, "database">,
  newPool: RqlPoolFactory<P>,
): P {
  const url = rqlDatabaseUrl(config);
  if (!url) {
    throw new Error(
      "RQL has no database: set RQL_DATABASE_URL or DATABASE_URL to a Postgres database.",
    );
  }
  const base = poolConfig(url, sslConfig(url, config.database.ssl), config);
  const pool = newPool({
    ...base,
    max: RQL_POOL_MAX,
    connectionTimeoutMillis: Math.min(
      base.connectionTimeoutMillis ?? RQL_CONNECT_WAIT_MS,
      RQL_CONNECT_WAIT_MS,
    ),
  });
  attachPoolErrorHandler(pool);
  hardenPoolClients(pool, { logWarn: (message, error) => logger.warn({ err: error }, message) });
  return pool;
}

/** The url RQL connects to: RQL_DATABASE_URL, else DATABASE_URL. */
export function rqlDatabaseUrl(config: Pick<Config, "database">): string | undefined {
  return config.database.rqlUrl ?? config.database.url;
}

/** What `detectRqlLogin` needs: one query, with rows as arrays. */
export interface RqlLoginDb {
  query(text: string): Promise<{ rows: unknown[] }>;
}

/** Reads who the connection logged in as, and what that login and `ratel_rql` can do. */
export async function detectRqlLogin(db: RqlLoginDb): Promise<RqlLogin> {
  const { rows } = await db.query(
    `select session_user::text,
       r.rolsuper
         or exists (
           select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'rql' and pg_has_role(session_user, c.relowner, 'member'))
         or exists (
           select 1 from pg_auth_members m
           where m.member = r.oid and m.roleid is distinct from to_regrole('${RQL_ROLE}'))
         or exists (
           select 1 from pg_class c
           where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
             and has_table_privilege(session_user, c.oid, 'select')),
       coalesce(has_function_privilege(
         to_regrole('${RQL_ROLE}'), 'pg_catalog.set_config(text, text, boolean)', 'execute'), true)
     from pg_roles r where r.rolname = session_user`,
  );
  const [login, owner, canSet] = (rows as [string, boolean, boolean][])[0];
  return { login, dedicated: !owner, settingsFixed: !canSet };
}

/** The line of the log for a login: what keeps a query in its project there. */
export function rqlLoginMessage({ login, dedicated, settingsFixed }: RqlLogin): string {
  const who = dedicated
    ? `RQL logs in as "${login}", a login of its own: the database refuses every read outside the rql views.`
    : `RQL logs in as "${login}", a role that can read the base tables.`;
  if (settingsFixed) {
    return `${who} The role ratel_rql cannot run set_config: a statement cannot change its role or its project.`;
  }
  return dedicated
    ? `${who} The role ratel_rql can run set_config, so the compiler keeps a query in its project.`
    : `${who} The compiler alone keeps a query in its project and in the rql views. For a second wall in the database, give RQL a login of its own (RQL_DATABASE_URL).`;
}

async function logRqlLogin(
  db: RqlLoginDb,
  log: { info(message: string): void; warn(fields: object, message: string): void },
): Promise<void> {
  try {
    log.info(rqlLoginMessage(await detectRqlLogin(db)));
  } catch (error) {
    log.warn({ err: error }, "RQL could not read which login it has");
  }
}

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getConfig } from "@/config";
import { hardenPoolClients, poolConfig } from "@/lib/platform/db/pool";
import { guardProjectTransactions } from "@/lib/platform/db/project-writes";
import * as tables from "@/lib/platform/db/tables";
import { getLogger, type LogError } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";

export interface PoolErrorObservabilityDeps {
  logError: LogError;
  reportServerException: typeof reportServerException;
}

const logger = getLogger("db");
const defaultPoolErrorDeps: PoolErrorObservabilityDeps = {
  logError: (message, error, fields) => logger.error({ ...fields, err: error }, message),
  reportServerException,
};

/**
 * Lazily-initialized drizzle client over node-postgres. Lazy so that merely importing this
 * module never requires `database.url` (DATABASE_URL) (builds stay green before a database exists), and the
 * pool does not open a socket until the first query. The L1 tables are attached so the
 * client's type matches a test PGlite built the same way; modules import their own fragments
 * for the query builder, which is all the app uses.
 */
type Db = ReturnType<typeof createDb>;

/**
 * TLS: local plaintext Postgres gets none; anything else gets TLS without certificate pinning.
 * Override with `database.ssl` (DATABASE_SSL) = "disable" | "require".
 */
export function sslConfig(
  url: string,
  mode = getConfig().database.ssl,
): false | { rejectUnauthorized: boolean } {
  const resolved = mode ?? (/localhost|127\.0\.0\.1/.test(url) ? "disable" : "require");
  return resolved === "disable" ? false : { rejectUnauthorized: false };
}

/** How full a pool is: its connections, those nothing uses, and the requests waiting for one. */
export type PoolStats = { total: number; idle: number; waiting: number };

let _pool: Pool | undefined;

/** The fill level of this process's pool; undefined before the first `getDb()`. */
export function poolStats(
  pool: Pick<Pool, "totalCount" | "idleCount" | "waitingCount"> | undefined = _pool,
): PoolStats | undefined {
  if (!pool) return undefined;
  return { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
}

function createDb(url: string) {
  const pool = new Pool(poolConfig(url, sslConfig(url)));
  _pool = pool;
  attachPoolErrorHandler(pool);
  hardenPoolClients(pool, {
    logWarn: (message, error) => logger.warn({ err: error }, message),
  });
  // A job's transactions take its project row first (`project-writes.ts`).
  return guardProjectTransactions(drizzle({ client: pool, schema: tables }));
}

export function attachPoolErrorHandler(
  pool: Pick<Pool, "on">,
  deps: PoolErrorObservabilityDeps = defaultPoolErrorDeps,
): void {
  pool.on("error", (error) => {
    deps.logError("idle pool client error", error);
    try {
      deps.reportServerException(error, "system:database", { component: "pg_pool" });
    } catch (captureError) {
      deps.logError("exception capture failed", captureError);
    }
  });
}

let _db: Db | undefined;

/** Whether a database connection is configured, so pages can degrade before one exists. */
export function isDbConfigured(): boolean {
  return !!getConfig().database.url;
}

export function getDb(): Db {
  if (!_db) {
    const url = getConfig().database.url;
    if (!url) {
      throw new Error(
        "DATABASE_URL is not set: provision a Postgres database and add it to the environment.",
      );
    }
    _db = createDb(url);
  }
  return _db;
}

/** Tests: what `getDb()` answers in this process, until the returned function puts it back. */
export function setDbForTest(db: Db): () => void {
  const saved = _db;
  _db = db;
  return () => {
    _db = saved;
  };
}

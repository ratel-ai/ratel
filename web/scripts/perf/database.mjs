// The performance scripts' own database: PERF_DATABASE_URL, or the database `ratel_perf` on the
// server DATABASE_URL names, so a baseline never writes into the database you develop on.

import pg from "pg";

export const PERF_DATABASE = "ratel_perf";

/** PERF_DATABASE_URL, else DATABASE_URL with its database renamed to `ratel_perf`. */
export function perfDatabaseUrl(env) {
  if (env.PERF_DATABASE_URL) return env.PERF_DATABASE_URL;
  if (!env.DATABASE_URL) throw new Error("set DATABASE_URL (web/.env.local) or PERF_DATABASE_URL");
  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${PERF_DATABASE}`;
  return url.toString();
}

/**
 * Throws unless `url` (with the libpq variables in `env`) can only reach this machine: baseline and
 * compare migrate the database and serve a production build on it, so they refuse a shared one, as
 * perf:seed does. Runs under tsx, which resolves the console's own check.
 */
export async function assertLocalPerfDatabase(url, env) {
  const { localDatabaseProblem } = await import("../../src/lib/console/seed/local-database.ts");
  const problem = localDatabaseProblem(url, env);
  if (problem)
    throw new Error(
      `refusing to measure against the performance database: ${problem}. Point PERF_DATABASE_URL or DATABASE_URL at your local Postgres.`,
    );
}

/** Creates the database of `url` on its server when it is missing; true when it did. */
export async function ensureDatabase(url) {
  const target = new URL(url);
  const name = decodeURIComponent(target.pathname.slice(1));
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`not a plain database name: ${name}`);
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const found = await client.query("select 1 from pg_database where datname = $1", [name]);
    if (found.rowCount) return false;
    await client.query(`create database ${name}`);
    return true;
  } finally {
    await client.end();
  }
}

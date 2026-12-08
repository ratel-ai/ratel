import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getConfig } from "@/config";
import type { AccountsDb } from "./store";

/**
 * The login's own small pool, opened on the first query. The adapters are the lowest layer and
 * may not import the platform's client (ADR-0004), and the proxy, which checks a session on
 * each console request, needs only these three tables.
 */
let db: AccountsDb | undefined;

export function accountsDb(): AccountsDb {
  if (db) return db;
  const { url, ssl } = getConfig().database;
  if (!url) throw new Error("DATABASE_URL is not set: the login needs the database.");
  const mode = ssl ?? (/localhost|127\.0\.0\.1/.test(url) ? "disable" : "require");
  const pool = new Pool({
    connectionString: url,
    max: 3,
    connectionTimeoutMillis: 5_000,
    ssl: mode === "disable" ? false : { rejectUnauthorized: false },
  });
  pool.on("error", (error) =>
    // biome-ignore lint/suspicious/noConsole: the platform logger is a higher layer (ADR-0004)
    console.error("login pool: idle client error", error),
  );
  db = drizzle({ client: pool }) as unknown as AccountsDb;
  return db;
}

/** Whether a database is configured, so the login can say so instead of failing. */
export function accountsDbConfigured(): boolean {
  return !!getConfig().database.url;
}

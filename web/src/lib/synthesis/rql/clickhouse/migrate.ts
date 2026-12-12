import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ClickHouseSettings, openClickHouse } from "@/lib/platform/clickhouse/client";
import {
  quoteIdentifier,
  renderClickHouseSql,
  runClickHouseMigrations,
} from "@/lib/platform/clickhouse/migrate";
import { registerClickHouseMigrations } from "@/lib/platform/clickhouse/readiness";
import { RQL_JOURNAL_TABLE } from "@/lib/platform/clickhouse/readiness-state";
import { getLogger } from "@/lib/platform/logger";
import { cleanClickHouseError, rqlAccessStatements, rqlSecrets } from "./access";

/**
 * The read side of RQL in ClickHouse: the views of `migrations/` (their own journal), then the
 * access of the user of RQL (`access.ts`) when its password is set. Runs after the telemetry
 * migrations, in the process that migrates them.
 */

export const RQL_CLICKHOUSE_MIGRATIONS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "migrations",
);

/** The journal of the RQL migrations, in the telemetry database. */
export { RQL_JOURNAL_TABLE };

// The readiness check reads this folder too: RQL runs on ClickHouse only when it is complete.
registerClickHouseMigrations({
  folder: RQL_CLICKHOUSE_MIGRATIONS_DIR,
  journal: RQL_JOURNAL_TABLE,
});

/** The database of the RQL views. */
export const RQL_CLICKHOUSE_DATABASE = "rql";

export async function migrateRqlClickHouse({
  settings,
  rqlDatabase = RQL_CLICKHOUSE_DATABASE,
  log = (line) => getLogger("clickhouse").info(line),
}: {
  settings: ClickHouseSettings;
  rqlDatabase?: string;
  log?: (line: string) => void;
}): Promise<string[]> {
  const applied = await runClickHouseMigrations({
    settings,
    migrationsFolder: RQL_CLICKHOUSE_MIGRATIONS_DIR,
    journalTable: RQL_JOURNAL_TABLE,
    replacements: {
      rql_database: quoteIdentifier(rqlDatabase),
      telemetry_database: quoteIdentifier(settings.database),
    },
    log,
  });
  if (!settings.rqlPassword) {
    log("[clickhouse] CLICKHOUSE_RQL_PASSWORD is not set: RQL does not run on ClickHouse");
    return applied;
  }
  const statements = rqlAccessStatements(
    { rqlDatabase, telemetryDatabase: settings.database, user: settings.rqlUser },
    settings.rqlPassword,
  );
  const client = await openClickHouse(settings, { database: null });
  try {
    for (const statement of statements) {
      await client.command({ query: renderClickHouseSql(statement, settings.cluster) });
    }
  } catch (error) {
    // The statements hold the password and the secret of the keys, and ClickHouse can print a
    // statement in its error: the error that goes on to the log of the migrate is cleaned of both.
    throw cleanClickHouseError(error, rqlSecrets(settings.rqlPassword));
  } finally {
    await client.close();
  }
  log(`[clickhouse] the RQL user ${settings.rqlUser} can read ${rqlDatabase}`);
  return applied;
}

/**
 * Apply pending migrations from lib/platform/db/migrations.
 *
 *   pnpm --filter @ratel/platform migrate        against `database.url` (DATABASE_URL; no-op when unset)
 *
 * The settings come from src/config.ts (env and/or the CONFIG_PATH file). In the image the server
 * can do the same at boot with `database.migrateOnBoot` (DATABASE_MIGRATE_ON_BOOT=1); this script
 * is for operators who migrate as a separate step. A failure exits non-zero so a deploy never
 * serves against a mismatched schema. With `telemetry.clickhouse.url` (CLICKHOUSE_URL) it also
 * applies the ClickHouse telemetry migrations (ADR-0025). A ClickHouse failure is logged
 * (`clickhouse_migration_failed`) and the step still succeeds: Postgres is the record, and the app
 * leaves ClickHouse unused until its migrations are complete. With `telemetry.clickhouse.only`
 * (CLICKHOUSE_ONLY=1) ClickHouse is the only store of the trace data, and its failure fails the step.
 */
import { getConfig } from "../src/config";
import { runClickHouseMigrations, runMigrationStep } from "../src/lib/platform/clickhouse/migrate";
import { migrateRqlClickHouse } from "../src/lib/synthesis/rql/clickhouse/migrate";
import { runMigrations } from "../src/lib/platform/db/migrate";

async function main() {
  const config = getConfig();
  const url = config.database.url;
  if (!url) {
    console.log("[migrate] database.url (DATABASE_URL) not set; skipping migrations");
    return;
  }
  console.log(`[migrate] applying pending migrations (env: ${config.app.environment})`);
  const settings = config.telemetry.clickhouse;
  const failure = await runMigrationStep({
    postgres: async () => {
      await runMigrations({ url });
      console.log("[migrate] database is up to date");
    },
    clickhouse: settings.url
      ? [
          () => runClickHouseMigrations({ settings }),
          () => migrateRqlClickHouse({ settings }),
        ]
      : [],
    clickHouseRequired: settings.only,
    onClickHouseFailure: (fault) =>
      console.error(JSON.stringify({ event: "clickhouse_migration_failed", ...fault })),
  });
  if (settings.url && !failure) {
    console.log("[clickhouse] telemetry tables and RQL views are up to date");
  } else if (failure) {
    console.error("[clickhouse] migration failed; the app runs on Postgres until it is applied");
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migrate] FAILED; refusing to run against a mismatched schema");
    console.error(err);
    process.exit(1);
  });

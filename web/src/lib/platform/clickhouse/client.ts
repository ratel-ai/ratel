import type { ClickHouseClient } from "@clickhouse/client";
import { type Config, getConfig } from "@/config";
import {
  clickHouseMigrated,
  RQL_JOURNAL_TABLE,
  TELEMETRY_JOURNAL,
} from "@/lib/platform/clickhouse/readiness-state";

/** The ClickHouse settings (`telemetry.clickhouse`, ADR-0025). */
export type ClickHouseSettings = Config["telemetry"]["clickhouse"];

/** Whether this deployment has a ClickHouse server: `telemetry.clickhouse.url` (CLICKHOUSE_URL). */
export function clickHouseEnabled(config: Pick<Config, "telemetry"> = getConfig()): boolean {
  return Boolean(config.telemetry.clickhouse.url);
}

/**
 * A new client for the server of `settings`. The driver loads here, on the first call: a
 * deployment without a ClickHouse URL never loads `@clickhouse/client`. `database` overrides the
 * configured database; `null` connects with none (to create it). The caller closes the client.
 */
export async function openClickHouse(
  settings: ClickHouseSettings,
  options: { database?: string | null } = {},
): Promise<ClickHouseClient> {
  if (!settings.url) throw new Error("telemetry.clickhouse.url (CLICKHOUSE_URL) is not set");
  const { createClient } = await import("@clickhouse/client");
  const database = options.database === undefined ? settings.database : options.database;
  return createClient({
    url: settings.url,
    ...(settings.user ? { username: settings.user } : {}),
    ...(settings.password ? { password: settings.password } : {}),
    ...(database ? { database } : {}),
    request_timeout: settings.requestTimeoutMs,
    application: "ratel",
  });
}

/**
 * Whether this deployment can run RQL on ClickHouse: a ClickHouse URL, the password of the user
 * of RQL (`CLICKHOUSE_RQL_PASSWORD`), and complete migrations of the telemetry tables and the RQL
 * views (`readiness-state.ts`). The switches `rqlClickhouse` and `rqlClickhouseShadow` are off
 * without it (`experimental-features.ts`), so RQL answers from Postgres.
 */
export function clickHouseReadyForRql(
  config: Partial<Pick<Config, "telemetry">> = getConfig(),
): boolean {
  const settings = config.telemetry?.clickhouse;
  if (!settings?.url || !settings.rqlPassword) return false;
  return clickHouseMigrated([TELEMETRY_JOURNAL, RQL_JOURNAL_TABLE]);
}

/**
 * Whether this deployment can read the telemetry tables of ClickHouse: a ClickHouse URL and
 * complete migrations of the telemetry tables (`readiness-state.ts`). The switches
 * `agentsClickhouse` and `agentsClickhouseShadow` are off without it, so the Overview map, the
 * Agents page and `list_agents` read Postgres.
 */
export function clickHouseReadyForReads(
  config: Partial<Pick<Config, "telemetry">> = getConfig(),
): boolean {
  if (!config.telemetry?.clickhouse.url) return false;
  return clickHouseMigrated([TELEMETRY_JOURNAL]);
}

let shared: Promise<ClickHouseClient> | undefined;

/** The process's one client for the configured database; null without a ClickHouse URL. */
export async function clickHouse(): Promise<ClickHouseClient | null> {
  const settings = getConfig().telemetry.clickhouse;
  if (!settings.url) return null;
  shared ??= openClickHouse(settings);
  try {
    return await shared;
  } catch (error) {
    shared = undefined;
    throw error;
  }
}

/** Closes the shared client; the next `clickHouse()` opens a new one. */
export async function closeClickHouse(): Promise<void> {
  const open = shared;
  shared = undefined;
  if (open) await (await open).close();
}

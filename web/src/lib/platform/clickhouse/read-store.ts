import { AsyncLocalStorage } from "node:async_hooks";
import type { ClickHouseClient } from "@clickhouse/client";
import { getConfig } from "@/config";
import { clickHouse } from "@/lib/platform/clickhouse/client";
import { clickHouseMigrated } from "@/lib/platform/clickhouse/readiness-state";

/** Where a trace read takes its telemetry (ADR-0025, stage 5). */
export type TelemetryReadStore = "clickhouse" | "postgres";

const forced = new AsyncLocalStorage<TelemetryReadStore>();

/**
 * The store of the trace reads: Postgres without a ClickHouse URL, else
 * `telemetry.clickhouse.reads` (CLICKHOUSE_READS, `clickhouse` by default), and always ClickHouse
 * with `telemetry.clickhouse.only`. Otherwise, until the telemetry
 * migrations are complete (`readiness-state.ts`) ClickHouse gets no write, so the reads stay on
 * Postgres too. `withTelemetryReads` picks one for the reads inside it, as the tests that compare
 * both stores do.
 */
export function telemetryReadStore(): TelemetryReadStore {
  const settings = getConfig().telemetry.clickhouse;
  if (!settings.url) return "postgres";
  const store = forced.getStore();
  if (store) return store;
  // ClickHouse is the only store of the trace data (`telemetry.clickhouse.only`).
  if (settings.only) return "clickhouse";
  return settings.reads === "clickhouse" && clickHouseMigrated() ? "clickhouse" : "postgres";
}

/** Runs `work` with its trace reads on `store` (still Postgres without a ClickHouse URL). */
export function withTelemetryReads<T>(store: TelemetryReadStore, work: () => T): T {
  return forced.run(store, work);
}

/** The ClickHouse client of the trace reads, or null when they read Postgres. */
export async function telemetryReadClient(): Promise<ClickHouseClient | null> {
  return telemetryReadStore() === "clickhouse" ? clickHouse() : null;
}

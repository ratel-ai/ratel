import { type Config, getConfig } from "@/config";
import { clickHouseReadyForReads } from "@/lib/platform/clickhouse/client";
import { getLogger } from "@/lib/platform/logger";

/**
 * Which store answers a read of the Overview map (RTL-17, RTL-18, ADR-0025 stage 5): the agents
 * activity, the MCP servers and the calls per agent and server.
 *
 * - ClickHouse answers whenever the deployment can read it: a ClickHouse URL and complete
 *   migrations of the telemetry tables (`clickHouseReadyForReads`).
 * - Postgres answers otherwise, and when the ClickHouse read fails. A failed read logs
 *   `<read>_clickhouse_failed`.
 */

export interface StoreChoiceDeps {
  config: Partial<Pick<Config, "telemetry">>;
  /** Where a failed ClickHouse answer goes before Postgres answers: the log by default. */
  failed: (error: unknown, read: string) => void;
}

/** One read in both stores. Its first argument is the project. */
export interface StoreRead<A extends [string, ...unknown[]], R> {
  name: string;
  postgres: (...args: A) => Promise<R>;
  /** The ClickHouse reader: null when the deployment has no client. */
  clickhouse: () => Promise<((...args: A) => Promise<R>) | null>;
}

const log = getLogger("views.store-choice");

export const DEFAULT_STORE_CHOICE_DEPS: StoreChoiceDeps = {
  config: configLazily(),
  failed: (error, read) =>
    log.warn({ event: `${read}_clickhouse_failed`, error: errorText(error) }),
};

/** The read from ClickHouse when the deployment can read it, from Postgres otherwise. */
export function storeRead<A extends [string, ...unknown[]], R>(
  read: StoreRead<A, R>,
  overrides: Partial<StoreChoiceDeps> = {},
): (...args: A) => Promise<R> {
  const deps: StoreChoiceDeps = { ...DEFAULT_STORE_CHOICE_DEPS, ...overrides };
  return async (...args) => {
    if (clickHouseReadyForReads(deps.config)) {
      try {
        const clickhouse = await read.clickhouse();
        if (clickhouse) return await clickhouse(...args);
      } catch (error) {
        deps.failed(error, read.name);
      }
    }
    return read.postgres(...args);
  };
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** The deployment's config, read when a read asks for it (tests reset it between cases). */
function configLazily(): Partial<Pick<Config, "telemetry">> {
  return {
    get telemetry() {
      return getConfig().telemetry;
    },
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

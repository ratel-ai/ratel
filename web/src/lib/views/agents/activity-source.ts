import type { ClickHouseClient } from "@clickhouse/client";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import type { StoreChoiceDeps } from "../project-entities/store-choice";
import { clickHouseAgentActivity } from "./adapters/clickhouse-activity";
import { createDrizzleAgentStore } from "./adapters/drizzle-store";
import type { AgentStore } from "./ports/store";

/**
 * The agents activity (RTL-17): the list, the handoffs, the runs per day and the environments of
 * the Overview map, the Agents page and `list_agents`. It reads ClickHouse.
 */

/** The ClickHouse client of the map's reads: the process's one by default; a test's own otherwise. */
export type ClickHouseClientSource = () => Promise<ClickHouseClient | null>;

/**
 * The agents store of a page or an operation: the overrides from Postgres, the activity from
 * ClickHouse. `deps.client` is a test's client; the store-choice deps are accepted and unused.
 */
export function createAgentStore(
  db: BoundReadDb,
  deps: Partial<StoreChoiceDeps> & { client?: ClickHouseClientSource } = {},
): AgentStore {
  const source = deps.client;
  return createDrizzleAgentStore(db, {
    activity: async (projectId, window, merges) => {
      const client = (source ? await source() : null) ?? (await telemetryReadClient());
      return clickHouseAgentActivity(client)(projectId, window, merges);
    },
  });
}

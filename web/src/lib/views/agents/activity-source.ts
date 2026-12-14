import type { ClickHouseClient } from "@clickhouse/client";
import { clickHouse } from "@/lib/platform/clickhouse/client";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { type StoreChoiceDeps, storeRead } from "../project-entities/store-choice";
import { clickHouseAgentActivity } from "./adapters/clickhouse-activity";
import { createDrizzleAgentStore, postgresAgentActivity } from "./adapters/drizzle-store";
import type { AgentActivitySource, AgentStore } from "./ports/store";

/**
 * Which store reads the agents activity (RTL-17): the list, the handoffs, the runs per day and
 * the environments of the Overview map, the Agents page and `list_agents`. ClickHouse when the
 * deployment can read it, Postgres otherwise or when ClickHouse fails
 * (`project-entities/store-choice.ts`). Its log events start with `agents_activity_`.
 */

export interface AgentActivityDeps extends StoreChoiceDeps {
  /** The ClickHouse reader: the process's client by default; null without one. */
  clickhouse: () => Promise<AgentActivitySource | null>;
}

/** The ClickHouse client of the map's reads: the process's one by default; a test's own otherwise. */
export type ClickHouseClientSource = () => Promise<ClickHouseClient | null>;

/**
 * The agents store of a page or an operation: Postgres for everything, the activity from the
 * store choice. `deps` are a test's config and client.
 */
export function createAgentStore(
  db: BoundReadDb,
  deps: Partial<StoreChoiceDeps> & { client?: ClickHouseClientSource } = {},
): AgentStore {
  const { client = clickHouse, ...choice } = deps;
  return createDrizzleAgentStore(db, {
    activity: agentActivitySource(postgresAgentActivity(db), {
      ...choice,
      clickhouse: async () => {
        const open = await client();
        return open ? clickHouseAgentActivity(open) : null;
      },
    }),
  });
}

/** The activity reader: ClickHouse when the deployment can read it, `postgres` otherwise. */
export function agentActivitySource(
  postgres: AgentActivitySource,
  overrides: Partial<AgentActivityDeps> = {},
): AgentActivitySource {
  const { clickhouse = defaultClickHouse, ...choice } = overrides;
  return storeRead({ name: "agents_activity", postgres, clickhouse }, choice);
}

// — Helpers ——————————————————————————————————————————————————————————————————

async function defaultClickHouse(): Promise<AgentActivitySource | null> {
  const client = await clickHouse();
  return client ? clickHouseAgentActivity(client) : null;
}

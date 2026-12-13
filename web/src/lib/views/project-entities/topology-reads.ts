import { clickHouse } from "@/lib/platform/clickhouse/client";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { type ClickHouseClientSource, createAgentStore } from "../agents/activity-source";
import { listMcpServers } from "../mcp-servers/queries";
import {
  type AgentMcpCallsSource,
  clickHouseAgentMcpCalls,
  clickHouseMcpServers,
  type McpServersSource,
} from "./clickhouse-mcp";
import { listAgentMcpCalls } from "./queries";
import { type StoreChoiceDeps, storeRead } from "./store-choice";
import type { TopologyDeps } from "./topology";

/**
 * The reads of the Overview map (RTL-18): the agents activity, the MCP servers and the calls per
 * agent and server, each from the store `store-choice.ts` chooses. With ClickHouse ready, the map
 * reads no telemetry table of Postgres. Their log events start with `agents_activity_`,
 * `mcp_servers_` and `agent_mcp_calls_`.
 */

type Deps = Partial<StoreChoiceDeps> & { client?: ClickHouseClientSource };

/** What `readTopology` reads. `deps` are a test's config and client. */
export function createTopologyReads(db: BoundReadDb, deps: Deps = {}): TopologyDeps {
  return {
    agents: createAgentStore(db, deps),
    db,
    mcp: {
      servers: mcpServersSource((projectId, window) => listMcpServers(projectId, window, db), deps),
      calls: agentMcpCallsSource(
        (projectId, window, merges) => listAgentMcpCalls(projectId, window, merges, db),
        deps,
      ),
    },
  };
}

/** The servers list: ClickHouse when the deployment can read it, `postgres` otherwise. */
export function mcpServersSource(
  postgres: McpServersSource,
  { client = clickHouse, ...choice }: Deps = {},
): McpServersSource {
  return storeRead(
    {
      name: "mcp_servers",
      postgres,
      clickhouse: async () => {
        const open = await client();
        return open ? clickHouseMcpServers(open) : null;
      },
    },
    choice,
  );
}

/** The calls per agent and server: ClickHouse when the deployment can read it, `postgres` otherwise. */
export function agentMcpCallsSource(
  postgres: AgentMcpCallsSource,
  { client = clickHouse, ...choice }: Deps = {},
): AgentMcpCallsSource {
  return storeRead(
    {
      name: "agent_mcp_calls",
      postgres,
      clickhouse: async () => {
        const open = await client();
        return open ? clickHouseAgentMcpCalls(open) : null;
      },
    },
    choice,
  );
}

import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { type ClickHouseClientSource, createAgentStore } from "../agents/activity-source";
import { listMcpServers } from "../mcp-servers/queries";
import { listAgentMcpCalls } from "./queries";
import type { StoreChoiceDeps } from "./store-choice";
import { postgresSystemFacts } from "./systems-facts";
import { listSystems } from "./systems-reads";
import type { TopologyDeps } from "./topology";

/**
 * The reads of the Overview map (RTL-18): the agents activity (from the store `store-choice.ts`
 * chooses), the MCP servers, the calls per agent and server, and the LLM providers and MCP clients
 * (from ClickHouse). The facts of a system (repository, evals, a provider's cost) are in Postgres
 * and name no telemetry table. The agents activity's log events start with `agents_activity_`.
 */

type Deps = Partial<StoreChoiceDeps> & { client?: ClickHouseClientSource };

/** What `readTopology` reads. `deps` are a test's config and client of the agents activity. */
export function createTopologyReads(db: BoundReadDb, deps: Deps = {}): TopologyDeps {
  return {
    agents: createAgentStore(db, deps),
    db,
    mcp: {
      servers: (projectId, window) => listMcpServers(projectId, window),
      calls: (projectId, window, merges) => listAgentMcpCalls(projectId, window, merges),
    },
    systems: listSystems(),
    facts: postgresSystemFacts(db),
  };
}

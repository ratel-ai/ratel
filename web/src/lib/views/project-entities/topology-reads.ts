import { clickHouse } from "@/lib/platform/clickhouse/client";
import { type BoundReadDb, withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { type ClickHouseClientSource, createAgentStore } from "../agents/activity-source";
import { listMcpServers, type McpServerList } from "../mcp-servers/queries";
import {
  type AgentMcpCallsSource,
  clickHouseAgentMcpCalls,
  clickHouseMcpServers,
  type McpServersSource,
} from "./clickhouse-mcp";
import { type SwitchDeps, type SwitchSubject, sortedText, switchedRead } from "./clickhouse-switch";
import { type AgentMcpCalls, listAgentMcpCalls } from "./queries";
import type { TopologyDeps } from "./topology";

/**
 * The reads of the Overview map (RTL-18): the agents activity, the MCP servers and the calls per
 * agent and server, each from the store the switch `agentsClickhouse` chooses, with the shadow
 * mode of `agentsClickhouseShadow` (`clickhouse-switch.ts`). With the switch on and ClickHouse
 * ready, the map reads no telemetry table of Postgres. Their log events start with
 * `agents_activity_`, `mcp_servers_` and `agent_mcp_calls_`.
 */

type Deps = Partial<SwitchDeps> & { client?: ClickHouseClientSource };

/** What `readTopology` reads, for one project's subject. `deps` are a test's switches and client. */
export function createTopologyReads(
  db: BoundReadDb,
  subject: SwitchSubject,
  deps: Deps = {},
): TopologyDeps {
  return {
    agents: createAgentStore(db, subject, deps),
    db,
    mcp: {
      servers: mcpServersSource(
        subject,
        (projectId, window) => listMcpServers(projectId, window, db),
        deps,
      ),
      calls: agentMcpCallsSource(
        subject,
        (projectId, window, merges) => listAgentMcpCalls(projectId, window, merges, db),
        deps,
      ),
    },
  };
}

/** The servers list of a subject: ClickHouse or `postgres`, by the switches, with the shadow mode. */
export function mcpServersSource(
  subject: SwitchSubject,
  postgres: McpServersSource,
  { client = clickHouse, ...switches }: Deps = {},
): McpServersSource {
  return switchedRead(
    {
      name: "mcp_servers",
      postgres,
      clickhouse: async () => {
        const open = await client();
        return open ? clickHouseMcpServers(open) : null;
      },
      shadowPostgres: (projectId, window) =>
        withStatementTimeout((db) => listMcpServers(projectId, window, db), {
          operation: "mcp_servers_shadow",
        }),
      compare: compareMcpServers,
    },
    subject,
    switches,
  );
}

/** The calls per agent and server of a subject: ClickHouse or `postgres`, with the shadow mode. */
export function agentMcpCallsSource(
  subject: SwitchSubject,
  postgres: AgentMcpCallsSource,
  { client = clickHouse, ...switches }: Deps = {},
): AgentMcpCallsSource {
  return switchedRead(
    {
      name: "agent_mcp_calls",
      postgres,
      clickhouse: async () => {
        const open = await client();
        return open ? clickHouseAgentMcpCalls(open) : null;
      },
      shadowPostgres: (projectId, window, merges) =>
        withStatementTimeout((db) => listAgentMcpCalls(projectId, window, merges, db), {
          operation: "agent_mcp_calls_shadow",
        }),
      compare: compareMcpCalls,
    },
    subject,
    switches,
  );
}

/** The parts of two servers lists that differ: `servers`, `environments`; ties in any order. */
export function compareMcpServers(a: McpServerList, b: McpServerList): string[] {
  const servers = (list: McpServerList) =>
    sortedText(
      list.servers.map((row) => [
        row.key,
        row.role,
        row.calls,
        row.errors,
        row.p95Ms,
        row.sessions,
        row.firstSeenAt.getTime(),
        row.lastSeenAt.getTime(),
        row.version,
      ]),
    );
  return [
    ...(servers(a) === servers(b) ? [] : ["servers"]),
    ...(sortedText(a.environments) === sortedText(b.environments) ? [] : ["environments"]),
  ];
}

/** The parts of two call lists that differ: `calls`; ties in any order. */
export function compareMcpCalls(a: AgentMcpCalls[], b: AgentMcpCalls[]): string[] {
  const rows = (list: AgentMcpCalls[]) =>
    sortedText(list.map((row) => [row.agent, row.server, row.calls, row.errors]));
  return rows(a) === rows(b) ? [] : ["calls"];
}

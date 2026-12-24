import type { McpRole } from "@/lib/ingest/otlp/dimensions";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import {
  clickHouseMcpServerReads,
  type McpFacetRow,
  type McpServerReads,
  type McpToolRow,
} from "../project-entities/clickhouse-mcp-detail";

/**
 * The MCP servers of a project as entities (RC-777): each server a project
 * provides or consumes, read from ClickHouse's `spans` and the entity dimensions
 * ingest writes on them (RC-772: `mcp_server`, `mcp_role`, `mcp_session_id`).
 *
 * A server's provided and consumed sides are two rows: they count the same
 * calls from two processes, so their sums would count each call twice.
 */

export interface McpServerWindow {
  since: Date;
  /** Exclusive. */
  until: Date;
  /** Narrows the stats to one `deployment.environment(.name)`; the servers stay the same entities. */
  environment?: string | null;
}

export interface McpServerRef {
  key: string;
  /** Absent: the role with the most calls in the window. */
  role?: McpRole;
}

export interface McpServerRow {
  key: string;
  role: McpRole;
  /** The key: the span's `service.name` (provided) or the server named by the client (consumed). */
  displayName: string;
  /** The server's `service.version`, on the provided side only: a client span's version is the agent's. */
  version: string | null;
  calls: number;
  /** Calls with an error status or an `error.type` (a tool result with `isError`). */
  errors: number;
  errorRate: number;
  p95Ms: number;
  /** Distinct `mcp.session.id`; a call with no session counts its trace as the session. */
  sessions: number;
  /** Within the window. */
  firstSeenAt: Date;
  lastSeenAt: Date;
}

export interface McpServerList {
  servers: McpServerRow[];
  /** Every environment the window's MCP calls ran in, whatever the filter. */
  environments: string[];
}

export interface McpToolStat {
  tool: string;
  calls: number;
  errors: number;
  errorRate: number;
  p50Ms: number;
  p95Ms: number;
}

export interface McpValueCount {
  value: string;
  calls: number;
}

export interface McpCallingAgent {
  /** Null: no span of the call names an agent. */
  agent: string | null;
  calls: number;
}

/** An MCP client (`claude-code`) that called a provided server: a caller, never an agent (FCI-90). */
export interface McpCaller {
  /** Null: the call's span names no client. */
  client: string | null;
  calls: number;
}

export interface McpServerDetail {
  server: McpServerRow;
  /** The roles the server has in the window, busiest first. */
  roles: McpRole[];
  tools: McpToolStat[];
  agents: McpCallingAgent[];
  /** The MCP clients that called, busiest first. Empty for a consumed server: only the server's span names its client. */
  callers: McpCaller[];
  /**
   * `mcp.protocol.version` and `network.transport` in use. Absent (not empty)
   * when no span of the window keeps them: a span's `attributes` keep
   * neither key today (RC-773 adds them).
   */
  protocolVersions?: McpValueCount[];
  transports?: McpValueCount[];
}

/** The Postgres handle the callers pass; the reads no longer use it (they read ClickHouse). */
type ReadDb = unknown;

/** How far back the navigation looks for an MCP span. */
export const MCP_NAV_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

/**
 * The ClickHouse reads of these pages (RTL-2248). The list is the Overview map's reader,
 * `clickhouse-mcp.ts`, imported when used: it imports this module.
 */
async function clickHouseReads(): Promise<{
  reads: McpServerReads;
  list: (projectId: string, window: McpServerWindow) => Promise<McpServerList>;
}> {
  const client = await telemetryReadClient();
  const { clickHouseMcpServers } = await import("../project-entities/clickhouse-mcp");
  return { reads: clickHouseMcpServerReads(client), list: clickHouseMcpServers(client) };
}

/** The project's MCP servers in the window, busiest first. */
export async function listMcpServers(
  projectId: string,
  window: McpServerWindow,
  _db?: ReadDb,
): Promise<McpServerList> {
  return (await clickHouseReads()).list(projectId, window);
}

/** Every environment the window's MCP calls ran in; the window's `environment` is ignored. */
export async function listMcpEnvironments(
  projectId: string,
  window: McpServerWindow,
  _db?: ReadDb,
): Promise<string[]> {
  return (await clickHouseReads()).reads.environments(projectId, window);
}

/** One server's stats, tools, calling agents and (when kept) protocol versions and transports; null with no call in the window. */
export async function getMcpServer(
  projectId: string,
  ref: McpServerRef,
  window: McpServerWindow,
  _db?: ReadDb,
): Promise<McpServerDetail | null> {
  const { reads } = await clickHouseReads();
  const roles = (await reads.roles(projectId, ref.key, window)).map(toServerRow);
  const server = ref.role ? roles.find((row) => row.role === ref.role) : roles[0];
  if (!server) return null;
  const target = { key: server.key, role: server.role };
  const [tools, facets, agents, callers] = await Promise.all([
    reads.tools(projectId, target, window),
    reads.facets(projectId, target, window),
    reads.agents(projectId, target, window),
    target.role === "provided" ? reads.callers(projectId, target, window) : Promise.resolve([]),
  ]);
  return serverDetail(server, roles, tools, facets, agents, callers);
}

function serverDetail(
  server: McpServerRow,
  roles: McpServerRow[],
  tools: McpToolRow[],
  facets: McpFacetRow[],
  agents: McpCallingAgent[],
  callers: McpCaller[],
): McpServerDetail {
  const facet = (name: McpFacetRow["facet"]) =>
    facets
      .filter((row) => row.facet === name)
      .map((row) => ({ value: row.value, calls: Number(row.calls) }));
  const protocolVersions = facet("protocol");
  const transports = facet("transport");
  return {
    server,
    roles: roles.map((row) => row.role),
    tools: tools.map(toToolStat),
    agents: agents.map((row) => ({ agent: row.agent, calls: Number(row.calls) })),
    callers: callers.map((row) => ({ client: row.client, calls: Number(row.calls) })),
    ...(protocolVersions.length > 0 ? { protocolVersions } : {}),
    ...(transports.length > 0 ? { transports } : {}),
  };
}

/** Whether the project has an MCP span in the last {@link MCP_NAV_WINDOW_DAYS} days. */
export async function hasMcpSpans(
  projectId: string,
  _db?: ReadDb,
  now: Date = new Date(),
): Promise<boolean> {
  return (await projectsWithMcpSpans([projectId], undefined, now)).length > 0;
}

/** Of these projects, the ones {@link hasMcpSpans} is true for, in one round trip. */
export async function projectsWithMcpSpans(
  projectIds: readonly string[],
  _db?: ReadDb,
  now: Date = new Date(),
): Promise<string[]> {
  if (projectIds.length === 0) return [];
  return (await clickHouseReads()).reads.projectsWithMcpSpans(
    projectIds,
    new Date(now.getTime() - MCP_NAV_WINDOW_DAYS * DAY_MS),
  );
}

/** One server side's stats row, as `clickHouseMcpServerReads().roles` and the list read it. */
export interface StatsRow {
  key: string;
  role: McpRole;
  calls: number | string;
  errors: number | string;
  p95_ms: number | string;
  sessions: number | string;
  first_seen_at: Date | string;
  last_seen_at: Date | string;
  version: string | null;
}

/** A stats row as the list shows it; ClickHouse's rows (`project-entities/clickhouse-mcp.ts`) too. */
export function toServerRow(row: StatsRow): McpServerRow {
  const calls = Number(row.calls);
  const errors = Number(row.errors);
  return {
    key: row.key,
    role: row.role,
    displayName: row.key,
    version: row.version ?? null,
    calls,
    errors,
    errorRate: calls > 0 ? errors / calls : 0,
    p95Ms: ms(row.p95_ms),
    sessions: Number(row.sessions),
    firstSeenAt: new Date(row.first_seen_at),
    lastSeenAt: new Date(row.last_seen_at),
  };
}

function toToolStat(row: McpToolRow): McpToolStat {
  const calls = Number(row.calls);
  const errors = Number(row.errors);
  return {
    tool: row.tool,
    calls,
    errors,
    errorRate: calls > 0 ? errors / calls : 0,
    p50Ms: ms(row.p50_ms),
    p95Ms: ms(row.p95_ms),
  };
}

/** A latency to the hundredth of a millisecond: percentile_cont's float noise is not a reading. */
function ms(value: number | string): number {
  return Math.round(Number(value) * 100) / 100;
}

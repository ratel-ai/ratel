import type { ClickHouseClient } from "@clickhouse/client";
import {
  type McpCaller,
  type McpCallingAgent,
  type McpServerList,
  type McpServerRef,
  type McpServerWindow,
  type McpValueCount,
  type StatsRow,
  toServerRow,
} from "../mcp-servers/queries";
import { chTime, mergedKey, mergeParams, readRows } from "./clickhouse-read";
import type { AgentMcpCalls, EntityWindow } from "./queries";

/**
 * The MCP part of the Overview map over ClickHouse (RTL-18, ADR-0025 stage 5): the same rows as
 * `listMcpServers` (`mcp-servers/queries.ts`) and `listAgentMcpCalls` (`queries.ts`) read from
 * Postgres, from the table `spans` with `FINAL` (see `agents/adapters/clickhouse-activity.ts` for
 * the dedupe and the project scope).
 *
 * `listAgentMcpCalls` pairs the client and the server records of each call. Every step of its
 * rule stays inside one trace and one server, so here it is one scan of the window's MCP spans,
 * with window functions over `(trace_id, server)` in place of the self-joins of Postgres (a
 * ClickHouse CTE runs again at each use, and so would the scan):
 * 1. A call's agent is its own, else its caller, else its parent span's (a server span's parent is
 *    the client's span). The parent is read from the spans of the same traces that started at most
 *    a day before the window: Postgres has no such bound.
 * 2. Both sides: a trace and server with consumed and provided spans.
 * 3. Linked: a provided span whose parent is a consumed span of the same server, with no agent or
 *    the same one; the earliest such span per client. The pair counts once, as the client.
 * 4. The rest of both sides is clustered per tool (a cluster starts after every earlier call
 *    ended), and each cluster's clients and servers are matched by agent, then the unknown ones.
 *
 * Known differences, rare: an attribute stored as JSON `null` is the text `null` here and no
 * value in Postgres (the environment and `service.version`).
 */

/** Reads the project's MCP servers in the window: the stats of each side and the environments. */
export type McpServersSource = (
  projectId: string,
  window: McpServerWindow,
) => Promise<McpServerList>;

/** Reads the calls of each agent to each MCP server, merged keys read as their target. */
export type AgentMcpCallsSource = (
  projectId: string,
  window: EntityWindow,
  merges: ReadonlyMap<string, string>,
) => Promise<AgentMcpCalls[]>;

const MAX_SERVERS = 200;
const MAX_ENVIRONMENTS = 50;
const MAX_ROWS = 5_000;
const DAY_MS = 86_400_000;

/** The span's environment, as Postgres' `coalesce` of the two attributes; null with neither. */
export const ENVIRONMENT = `multiIf(
    mapContains(attributes, 'deployment.environment.name'), attributes['deployment.environment.name'],
    mapContains(attributes, 'deployment.environment'), attributes['deployment.environment'],
    NULL)`;
export const IS_ERROR = `(status_code = 2 OR has(attributes.keys, 'error.type'))`;

/** The servers list from ClickHouse: the stats and the environments, at once. */
export function clickHouseMcpServers(client: ClickHouseClient): McpServersSource {
  return async (projectId, window) => {
    const params = windowParams(projectId, window);
    // With no environment filter, one scan gives the stats and the environments: the attributes
    // are most of the read.
    const [stats, environments] = await Promise.all([
      readRows<ServerScanRow>(client, serverStatsQuery(window), params),
      window.environment
        ? readRows<{ value: string }>(client, ENVIRONMENTS_QUERY, params).then((rows) =>
            rows.map((row) => row.value),
          )
        : null,
    ]);
    return {
      servers: stats.slice(0, MAX_SERVERS).map((row) =>
        toServerRow({
          ...row,
          first_seen_at: new Date(Number(row.first_ms)),
          last_seen_at: new Date(Number(row.last_ms)),
          version: row.has_version ? row.version : null,
        }),
      ),
      environments:
        environments ??
        [...new Set(stats.flatMap((row) => row.environments ?? []))]
          .sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))
          .slice(0, MAX_ENVIRONMENTS),
    };
  };
}

/**
 * The other reads of the MCP server pages over ClickHouse (RTL-2248): the same rows as
 * `getMcpServer`, `listMcpEnvironments` and `projectsWithMcpSpans` (`mcp-servers/queries.ts`).
 * A provided call's agent is read from its parent span among the spans of the same traces that
 * started at most a day before the window, as `listAgentMcpCalls` here does.
 */
export interface McpServerReads {
  environments(projectId: string, window: McpServerWindow): Promise<string[]>;
  /** One server's sides, busiest first. */
  roles(projectId: string, key: string, window: McpServerWindow): Promise<StatsRow[]>;
  tools(
    projectId: string,
    ref: Required<McpServerRef>,
    window: McpServerWindow,
  ): Promise<McpToolRow[]>;
  facets(
    projectId: string,
    ref: Required<McpServerRef>,
    window: McpServerWindow,
  ): Promise<McpFacetRow[]>;
  agents(
    projectId: string,
    ref: Required<McpServerRef>,
    window: McpServerWindow,
  ): Promise<McpCallingAgent[]>;
  callers(
    projectId: string,
    ref: Required<McpServerRef>,
    window: McpServerWindow,
  ): Promise<McpCaller[]>;
  projectsWithMcpSpans(projectIds: readonly string[], since: Date): Promise<string[]>;
}

export interface McpToolRow {
  tool: string;
  calls: number;
  errors: number;
  p50_ms: number;
  p95_ms: number;
}

export type McpFacetRow = McpValueCount & { facet: "protocol" | "transport" };

const MAX_TOOLS = 200;
const MAX_AGENTS = 50;
const MAX_CALLERS = 50;
const MAX_FACET_VALUES = 20;

/** A text attribute as Postgres' `->>`: null when the key is missing. */
function attribute(key: string): string {
  return `if(mapContains(attributes, '${key}'), attributes['${key}'], NULL)`;
}

export function clickHouseMcpServerReads(client: ClickHouseClient): McpServerReads {
  const serverSpans = (window: McpServerWindow) =>
    `${mcpSpans(window)} AND mcp_server = {key:String} AND mcp_role = {role:String}`;
  const refParams = (projectId: string, ref: Required<McpServerRef>, window: McpServerWindow) => ({
    ...windowParams(projectId, window),
    key: ref.key,
    role: ref.role,
  });
  const counted = <T extends { calls: number | string }>(rows: T[]) =>
    rows.map((row) => ({ ...row, calls: Number(row.calls) }));
  return {
    async environments(projectId, window) {
      const rows = await readRows<{ value: string }>(
        client,
        ENVIRONMENTS_QUERY,
        windowParams(projectId, window),
      );
      return rows.map((row) => row.value);
    },
    async roles(projectId, key, window) {
      const rows = await readRows<ServerScanRow>(client, serverStatsQuery(window, true), {
        ...windowParams(projectId, window),
        key,
      });
      return rows.slice(0, MAX_SERVERS).map(({ environments: _, ...row }) => ({
        ...row,
        first_seen_at: new Date(Number(row.first_ms)),
        last_seen_at: new Date(Number(row.last_ms)),
        version: row.has_version ? row.version : null,
      }));
    },
    async tools(projectId, ref, window) {
      const raw = `if(mapContains(attributes, 'gen_ai.tool.name'), attributes['gen_ai.tool.name'],
        replaceRegexpOne(name, '^(MCP send )?tools/call ?', ''))`;
      const rows = await readRows<McpToolRow>(
        client,
        `SELECT ${withoutServerPrefix(raw, "{key:String}")} AS tool,
            count() AS calls,
            countIf(${IS_ERROR}) AS errors,
            quantileExactInclusive(0.5)(duration_ms) AS p50_ms,
            quantileExactInclusive(0.95)(duration_ms) AS p95_ms
          FROM spans FINAL
          WHERE ${serverSpans(window)}
          GROUP BY tool
          ORDER BY calls DESC, tool
          LIMIT ${MAX_TOOLS}`,
        refParams(projectId, ref, window),
      );
      return counted(rows).map((row) => ({ ...row, errors: Number(row.errors) }));
    },
    async facets(projectId, ref, window) {
      const rows = await readRows<McpFacetRow>(
        client,
        `SELECT facet, assumeNotNull(facet_value) AS value, count() AS calls
          FROM (
            SELECT arrayJoin([
                tuple('protocol', ${attribute("mcp.protocol.version")}),
                tuple('transport', ${attribute("network.transport")})
              ]) AS f, tupleElement(f, 1) AS facet, tupleElement(f, 2) AS facet_value
            FROM spans FINAL
            WHERE ${serverSpans(window)}
          )
          WHERE facet_value IS NOT NULL
          GROUP BY facet, value
          ORDER BY facet, calls DESC, value
          LIMIT ${MAX_FACET_VALUES * 2}`,
        refParams(projectId, ref, window),
      );
      return counted(rows);
    },
    async agents(projectId, ref, window) {
      const rows = await readRows<McpCallingAgent>(
        client,
        `SELECT coalesce(s.agent_key, s.caller_agent_key, p.agent_key, p.caller_agent_key) AS agent,
            count() AS calls
          FROM (
            SELECT trace_id, parent_span_id, agent_key, caller_agent_key
            FROM spans FINAL WHERE ${serverSpans(window)}
          ) AS s
          LEFT JOIN (
            SELECT trace_id, span_id, agent_key, caller_agent_key
            FROM spans FINAL
            WHERE project_id = {projectId:String} AND started_at >= {parentSince:DateTime64(6, 'UTC')}
              AND trace_id IN (SELECT trace_id FROM spans FINAL WHERE ${serverSpans(window)})
          ) AS p ON p.trace_id = s.trace_id AND p.span_id = s.parent_span_id
          GROUP BY agent
          ORDER BY calls DESC, agent NULLS LAST
          LIMIT ${MAX_AGENTS}`,
        refParams(projectId, ref, window),
      );
      return counted(rows);
    },
    async callers(projectId, ref, window) {
      const rows = await readRows<McpCaller>(
        client,
        `SELECT mcp_client AS client, count() AS calls
          FROM spans FINAL
          WHERE ${serverSpans(window)}
          GROUP BY client
          ORDER BY calls DESC, client NULLS LAST
          LIMIT ${MAX_CALLERS}`,
        refParams(projectId, ref, window),
      );
      return counted(rows);
    },
    async projectsWithMcpSpans(projectIds, since) {
      const rows = await readRows<{ id: string }>(
        client,
        `SELECT DISTINCT project_id AS id
          FROM spans FINAL
          WHERE project_id IN {projectIds:Array(String)} AND mcp_server IS NOT NULL
            AND started_at >= {since:DateTime64(6, 'UTC')}`,
        { projectIds: [...projectIds], since: chTime(since) },
      );
      const found = new Set(rows.map((row) => row.id));
      return projectIds.filter((id) => found.has(id));
    },
  };
}

/** The calls per agent and server from ClickHouse: one scan, busiest first. */
export function clickHouseAgentMcpCalls(client: ClickHouseClient): AgentMcpCallsSource {
  return async (projectId, window, merges) => {
    const rows = await readRows<CallsRow>(client, agentMcpCallsQuery(window), {
      ...windowParams(projectId, window),
      ...mergeParams(merges),
    });
    return rows.map((row) => ({
      agent: row.agent,
      server: row.server,
      calls: Number(row.calls),
      errors: Number(row.errors),
    }));
  };
}

// — Queries ————————————————————————————————————————————————————————————————————

/** One row per server and side: calls, errors, p95, sessions, first and last seen, the newest version. */
function serverStatsQuery(window: McpServerWindow, onlyKey = false): string {
  // Every server, so that the environments of the cut ones count too: the list cuts at 200.
  const environments = window.environment
    ? ""
    : `,\n      groupUniqArrayIf(assumeNotNull(${ENVIRONMENT}), ${ENVIRONMENT} IS NOT NULL) AS environments`;
  return `
    SELECT assumeNotNull(mcp_server) AS key, assumeNotNull(mcp_role) AS role,
      count() AS calls,
      countIf(${IS_ERROR}) AS errors,
      quantileExactInclusive(0.95)(duration_ms) AS p95_ms,
      uniqExact(ifNull(mcp_session_id, concat('trace:', trace_id))) AS sessions,
      toUnixTimestamp64Milli(min(started_at)) AS first_ms,
      toUnixTimestamp64Milli(max(started_at)) AS last_ms,
      countIf(mcp_role = 'provided' AND mapContains(attributes, 'service.version')) > 0 AS has_version,
      argMaxIf(attributes['service.version'], started_at,
        mcp_role = 'provided' AND mapContains(attributes, 'service.version')) AS version${environments}
    FROM spans FINAL
    WHERE ${mcpSpans(window)}${onlyKey ? " AND mcp_server = {key:String}" : ""}
    GROUP BY key, role
    ORDER BY calls DESC, key, role`;
}

/** Every environment of the window's MCP calls; the window's `environment` is ignored. */
const ENVIRONMENTS_QUERY = `
  SELECT DISTINCT assumeNotNull(${ENVIRONMENT}) AS value
  FROM spans FINAL
  WHERE project_id = {projectId:String} AND mcp_server IS NOT NULL
    AND started_at >= {since:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}
    AND ${ENVIRONMENT} IS NOT NULL
  ORDER BY value
  LIMIT ${MAX_ENVIRONMENTS}`;

/**
 * The rule of `agentMcpCallsQuery` in Postgres, one level per step (innermost first). Each level
 * names its columns and computes each name once: ClickHouse copies an alias's expression where the
 * alias is used, and carries every column of `SELECT *` through each sort of a window.
 */
function agentMcpCallsQuery(window: EntityWindow): string {
  const ts = "PARTITION BY trace_id, server";
  const ordered = "PARTITION BY trace_id, server, tool, kind ORDER BY started_at, span_id";
  const group = "PARTITION BY trace_key, server, tool, cluster, kind";
  const span = "trace_id, span_id, parent_id, server, role, started_at, ended_at, failed, agent";
  return `
    SELECT agent, server, sum(n_calls) AS calls, sum(n_errors) AS errors
    FROM (
      -- The calls and errors of each group: plain and linked calls as they are; a cluster's known
      -- agent its matched calls; the unknown one what the known ones leave.
      SELECT agent, server,
        multiIf(kind != 'unlinked', n_rows,
          agent IS NOT NULL, greatest(clients, servers),
          unknown_clients + unknown_servers_left) AS n_calls,
        multiIf(kind != 'unlinked', n_failed,
          agent IS NOT NULL, client_errors + servers_left_errors,
          kept_errors + least(unknown_servers_left,
            greatest(server_errors - known_client_errors - kept_errors, 0))) AS n_errors
      FROM (
        SELECT agent, server, kind, n_rows, n_failed, clients, servers, client_errors,
          server_errors, servers_left_errors, known_client_errors, unknown_clients,
          greatest(servers - known_clients - unknown_clients, 0) AS unknown_servers_left,
          client_errors - greatest(least(given, client_errors, known_server_errors),
            client_errors - unknown_clients) AS kept_errors
        FROM (
          SELECT *, least(clients, known_servers_left) AS given,
            clients - least(clients, known_servers_left) AS unknown_clients
          FROM (
            -- What the known agents of the same cluster leave over.
            SELECT *,
              sumIf(clients_left, agent IS NOT NULL) OVER (${group}) AS known_clients,
              sumIf(servers_left, agent IS NOT NULL) OVER (${group}) AS known_servers_left,
              sumIf(clients_left_errors, agent IS NOT NULL) OVER (${group}) AS known_client_errors,
              sumIf(servers_left_errors, agent IS NOT NULL) OVER (${group}) AS known_server_errors
            FROM (
              SELECT *,
                greatest(servers - clients, 0) AS servers_left,
                greatest(clients - servers, 0) AS clients_left,
                least(greatest(servers - clients, 0), greatest(server_errors - client_errors, 0)) AS servers_left_errors,
                least(greatest(clients - servers, 0), greatest(client_errors - server_errors, 0)) AS clients_left_errors
              FROM (
                -- The counts of each cluster and agent; a plain or linked call needs no cluster.
                SELECT if(kind = 'unlinked', trace_id, '') AS trace_key, server, tool,
                  if(kind = 'unlinked', cluster_no, 0) AS cluster, agent, kind,
                  toInt64(count()) AS n_rows,
                  toInt64(countIf(failed)) AS n_failed,
                  toInt64(countIf(role = 'consumed')) AS clients,
                  toInt64(countIf(role = 'provided')) AS servers,
                  toInt64(countIf(role = 'consumed' AND failed)) AS client_errors,
                  toInt64(countIf(role = 'provided' AND failed)) AS server_errors
                FROM (
                  SELECT ${span}, kind, tool,
                    countIf(started_at > earlier_end) OVER (${ordered} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cluster_no
                  FROM (
                    -- A cluster starts after every earlier call of its tool ended.
                    SELECT ${span}, kind, tool,
                      max(ended_at) OVER (${ordered} ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS earlier_end
                    FROM (
                      -- A plain or linked call needs no tool: one group for all of them.
                      SELECT trace_id, span_id, parent_id, server, role, started_at, ended_at, failed,
                        if(linked, coalesce(agent, link_agent), agent) AS agent,
                        multiIf(NOT both_sides, 'plain', linked, 'linked', 'unlinked') AS kind,
                        if(NOT both_sides OR linked, '', raw_tool) AS tool
                      FROM (
                            -- The client spans the chosen server spans link.
                            SELECT ${span}, both_sides, raw_tool,
                              role = 'consumed' AND link_at > 0 AS linked,
                              if(link_at > 0, links[link_at].2, NULL) AS link_agent
                            FROM (
                              SELECT ${span}, both_sides, raw_tool, chosen,
                                arrayFirstIndex(pair -> pair.1 = span_id, links) AS link_at, links
                              FROM (
                                SELECT ${span}, both_sides, raw_tool, chosen,
                                  groupArrayIf(tuple(parent_id, agent), chosen) OVER (${ts}) AS links
                                FROM (
                                  -- The earliest linkable server span of each client span.
                                  SELECT ${span}, both_sides, raw_tool,
                                    candidate AND row_number() OVER (
                                      PARTITION BY trace_id, server, candidate, parent_id
                                      ORDER BY started_at, span_id) = 1 AS chosen
                                  FROM (
                                    -- A server span whose parent is a client span of the same
                                    -- server, with no agent or the same one.
                                    SELECT ${span}, both_sides, raw_tool,
                                      role = 'provided' AND both_sides AND parent_at > 0
                                        AND ifNull(parent_agent IS NULL OR parent_agent = agent, 0) AS candidate
                                    FROM (
                                      SELECT ${span}, both_sides, raw_tool,
                                        arrayFirstIndex(c -> c.1 = parent_id, consumed) AS parent_at,
                                        consumed[parent_at].2 AS parent_agent
                                      FROM (
                                        SELECT ${span}, raw_tool,
                                          min(role) OVER (${ts}) != max(role) OVER (${ts}) AS both_sides,
                                          groupArrayIf(tuple(span_id, agent), role = 'consumed') OVER (${ts}) AS consumed
                                        FROM (${callsQuery(window)})
                                      )
                                    )
                                  )
                                )
                              )
                            )
                            -- A chosen server span is its client's record: the pair counts once.
                            WHERE NOT chosen
                      )
                    )
                  )
                )
                GROUP BY trace_key, server, tool, cluster, agent, kind
              )
            )
          )
        )
      )
    )
    GROUP BY agent, server
    HAVING calls > 0
    ORDER BY calls DESC, agent, server
    LIMIT ${MAX_ROWS}`;
}

/** The window's MCP spans with their agent: their own, else their caller, else their parent's; after merges. */
function callsQuery(window: EntityWindow): string {
  // The MCP spans are read in a subquery of their own: a filter on the left side of a join with
  // `FINAL` is not pushed down to the read, which would read the whole table.
  return `
    SELECT s.trace_id AS trace_id, s.span_id AS span_id, s.parent_id AS parent_id,
      s.server AS server, s.role AS role, s.started_at AS started_at, s.ended_at AS ended_at,
      s.raw_tool AS raw_tool, s.failed AS failed,
      coalesce(s.agent_key, s.caller_agent_key, p.parent_agent, p.parent_caller) AS own_agent,
      if(own_agent IS NULL, NULL, ${mergedKey("own_agent")}) AS agent
    FROM (
      SELECT trace_id, span_id, ifNull(parent_span_id, '') AS parent_id,
        assumeNotNull(mcp_server) AS server, assumeNotNull(mcp_role) AS role,
        started_at, ended_at,
        ${withoutServerPrefix(
          `coalesce(nullIf(attributes['gen_ai.tool.name'], ''),
          replaceRegexpOne(name, '^(execute_tool|(MCP send )?tools/call) ?', ''))`,
          "assumeNotNull(mcp_server)",
        )} AS raw_tool,
        (status_code = 2 OR has(attributes.keys, 'error.type')) AS failed,
        agent_key, caller_agent_key
      FROM spans FINAL
      WHERE ${mcpSpans(window)}
    ) AS s
    LEFT JOIN (
      SELECT trace_id AS parent_trace, span_id AS parent_span, any(agent_key) AS parent_agent,
        any(caller_agent_key) AS parent_caller
      FROM spans FINAL
      WHERE project_id = {projectId:String}
        AND started_at >= {parentSince:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}
        AND (agent_key IS NOT NULL OR caller_agent_key IS NOT NULL)
        -- Only the parents of the calls that name no agent and no caller: no other call reads one.
        AND (trace_id, span_id) IN (
          SELECT trace_id, assumeNotNull(parent_span_id) FROM spans
          WHERE ${mcpSpans(window)}
            AND agent_key IS NULL AND caller_agent_key IS NULL AND parent_span_id IS NOT NULL
        )
      GROUP BY trace_id, span_id
    ) AS p ON p.parent_trace = s.trace_id AND p.parent_span = s.parent_id`;
}

/** The window's MCP spans of the project; one environment's when the window names one. */
function mcpSpans(window: EntityWindow, alias = ""): string {
  const environment = window.environment
    ? ` AND ${ENVIRONMENT.replaceAll("attributes", `${alias}attributes`)} = {environment:String}`
    : "";
  return `${alias}project_id = {projectId:String} AND ${alias}mcp_server IS NOT NULL
    AND ${alias}started_at >= {since:DateTime64(6, 'UTC')} AND ${alias}started_at < {until:DateTime64(6, 'UTC')}${environment}`;
}

/** A tool name less its server prefix (`mcp__<server>__`, `<server>__`); `(unnamed)` when empty. */
export function withoutServerPrefix(raw: string, server: string): string {
  const stripped = `multiIf(
      startsWith(${raw}, concat('mcp__', ${server}, '__')), substringUTF8(${raw}, lengthUTF8(${server}) + 8),
      startsWith(${raw}, concat(${server}, '__')), substringUTF8(${raw}, lengthUTF8(${server}) + 3),
      ${raw})`;
  return `if(empty(${stripped}), '(unnamed)', ${stripped})`;
}

// — Helpers ——————————————————————————————————————————————————————————————————

interface ServerScanRow extends Omit<StatsRow, "first_seen_at" | "last_seen_at" | "version"> {
  first_ms: string | number;
  last_ms: string | number;
  has_version: boolean | number;
  version: string;
  /** With no environment filter only: the environments of this server's side. */
  environments?: string[];
}

interface CallsRow {
  agent: string | null;
  server: string;
  calls: string | number;
  errors: string | number;
}

export function windowParams(projectId: string, window: EntityWindow): Record<string, unknown> {
  return {
    projectId,
    since: chTime(window.since),
    until: chTime(window.until),
    parentSince: chTime(new Date(window.since.getTime() - DAY_MS)),
    environment: window.environment ?? "",
  };
}

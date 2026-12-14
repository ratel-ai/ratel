import type { ClickHouseClient } from "@clickhouse/client";
import type {
  McpCaller,
  McpCallingAgent,
  McpServerRef,
  McpServerWindow,
  McpValueCount,
  StatsRow,
} from "../mcp-servers/queries";
import { chTime, readRows } from "./clickhouse-read";
import type { EntityWindow } from "./queries";

/**
 * The MCP reads of the views beyond the Overview map over ClickHouse (RTL-2248, ADR-0025 stage 5),
 * by the rules of `clickhouse-mcp.ts` (the environment, the error rule, the server prefix, dedupe
 * with `FINAL`): the reads of `mcp-servers/queries.ts` that the map does not make, and the shared
 * helpers of `clickhouse-entities.ts`. The helpers are copies, so that `clickhouse-mcp.ts` stays as
 * it is.
 *
 * Known differences, rare: an attribute stored as JSON `null` is the text `null` here and no
 * value in Postgres.
 */

const MAX_SERVERS = 200;
const MAX_ENVIRONMENTS = 50;
const DAY_MS = 86_400_000;

/** The span's environment, as Postgres' `coalesce` of the two attributes; null with neither. */
export const ENVIRONMENT = `multiIf(
    mapContains(attributes, 'deployment.environment.name'), attributes['deployment.environment.name'],
    mapContains(attributes, 'deployment.environment'), attributes['deployment.environment'],
    NULL)`;
export const IS_ERROR = `(status_code = 2 OR has(attributes.keys, 'error.type'))`;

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

interface ServerScanRow extends Omit<StatsRow, "first_seen_at" | "last_seen_at" | "version"> {
  first_ms: string | number;
  last_ms: string | number;
  has_version: boolean | number;
  version: string;
  /** With no environment filter only: the environments of this server's side. */
  environments?: string[];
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

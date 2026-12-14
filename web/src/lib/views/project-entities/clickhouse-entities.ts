import type { ClickHouseClient } from "@clickhouse/client";
import type { McpRole } from "@/lib/ingest/otlp/dimensions";
import { fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import { ENVIRONMENT, IS_ERROR, windowParams, withoutServerPrefix } from "./clickhouse-mcp-detail";
import { chTime, mergedKey, mergeParams, readRows } from "./clickhouse-read";
import type { EntityWindow } from "./queries";

/**
 * The agent and MCP server reads of `queries.ts` over ClickHouse (RTL-2248, ADR-0025 stage 5):
 * the same rows as its Postgres queries, from the table `spans` with `FINAL` (see
 * `agents/adapters/clickhouse-activity.ts` for the dedupe and the project scope). The calling
 * agent of a provided call is read from its parent among the spans of the same traces that
 * started at most a day before the window, as `clickhouse-mcp.ts` reads it.
 *
 * Known differences, rare: an attribute stored as JSON `null` is the text `null` here and no
 * value in Postgres (the tool name, `error.type`).
 */

const MAX_ROWS = 5_000;
const MAX_TOOLS = 200;
const RECENT_ERRORS = 10;
const DAY_MS = 86_400_000;
const DAY_US = 86_400_000_000;

const ERROR_TEXT = "nullIf(attributes['error.type'], '')";
const AGENT_TOOL_NAME = `if(attributes['gen_ai.tool.name'] != '', attributes['gen_ai.tool.name'],
  replaceRegexpOne(name, '^execute_tool ?', ''))`;
const MCP_TOOL_NAME = `if(mapContains(attributes, 'gen_ai.tool.name'), attributes['gen_ai.tool.name'],
  replaceRegexpOne(name, '^(MCP send )?tools/call ?', ''))`;

export interface McpSide {
  key: string;
  role: McpRole;
}

export type ReachRow = McpSide & { tool: string; agent: string | null; calls: number };

export interface EntityReads {
  agentMcpServerCounts(
    projectId: string,
    window: EntityWindow,
    merges: ReadonlyMap<string, string>,
  ): Promise<{ key: string; count: number }[]>;
  agentTools(
    projectId: string,
    sources: readonly string[],
    window: EntityWindow,
  ): Promise<
    {
      tool: string;
      server: string | null;
      calls: number;
      errors: number;
      p95_ms: number | null;
      last_error: string | null;
    }[]
  >;
  agentToolFailures(
    projectId: string,
    sources: readonly string[],
    window: EntityWindow,
    perTool: number,
    previewChars: number,
  ): Promise<
    {
      tool: string;
      server: string | null;
      trace_id: string;
      span_id: string;
      started_at: Date;
      duration_ms: number;
      error_type: string | null;
      message: string | null;
      input: string | null;
      output: string | null;
    }[]
  >;
  mcpDailyCalls(
    projectId: string,
    window: EntityWindow,
  ): Promise<(McpSide & { day: number; count: number })[]>;
  mcpReach(projectId: string, window: EntityWindow, only?: McpSide): Promise<ReachRow[]>;
  mcpLastErrors(
    projectId: string,
    window: EntityWindow,
  ): Promise<(McpSide & { tool: string; message: string | null })[]>;
  mcpServerP50(projectId: string, only: McpSide, window: EntityWindow): Promise<number | null>;
  mcpTopErrors(
    projectId: string,
    only: McpSide,
    window: EntityWindow,
  ): Promise<{ tool: string; message: string; count: number }[]>;
  mcpRecentErrors(
    projectId: string,
    only: McpSide,
    window: EntityWindow,
  ): Promise<
    {
      tool: string;
      message: string | null;
      agent: string | null;
      started_at: Date;
      trace_id: string;
      span_id: string;
    }[]
  >;
}

export function clickHouseEntityReads(client: ClickHouseClient): EntityReads {
  const read = <T>(query: string, params: Record<string, unknown>) =>
    readRows<T>(client, query, params);
  const params = (
    projectId: string,
    window: EntityWindow,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    ...windowParams(projectId, window),
    environmentSince: chTime(new Date(window.since.getTime() - DAY_MS)),
    ...extra,
  });
  const sideParams = (only?: McpSide) => (only ? { key: only.key, role: only.role } : {});
  const numbered = <T extends object>(rows: T[], ...keys: (keyof T)[]): T[] =>
    rows.map((row) => {
      const out = { ...row };
      for (const key of keys) out[key] = Number(row[key]) as T[keyof T];
      return out;
    });
  return {
    async agentMcpServerCounts(projectId, window, merges) {
      const rows = await read<{ key: string; count: number }>(
        `SELECT ${mergedKey("agent_key")} AS key, uniqExact(mcp_server) AS count
          FROM spans FINAL
          WHERE ${agentSpans(window)} AND mcp_server IS NOT NULL AND mcp_role = 'consumed'
          GROUP BY key
          ORDER BY key
          LIMIT ${MAX_ROWS}`,
        params(projectId, window, mergeParams(merges)),
      );
      return numbered(rows, "count");
    },

    async agentTools(projectId, sources, window) {
      const rows = await read<{
        tool: string;
        server: string | null;
        calls: number;
        errors: number;
        p95_ms: number | null;
        last_error: string | null;
        has_error: number | boolean;
      }>(
        `SELECT tool, server, count() AS calls, countIf(failed) AS errors,
            quantileExactInclusive(0.95)(duration_ms) AS p95_ms,
            argMaxIf(error_text, started_at, failed AND error_text IS NOT NULL) AS last_error,
            countIf(failed AND error_text IS NOT NULL) > 0 AS has_error
          FROM (
            SELECT ${withoutServerPrefix(AGENT_TOOL_NAME, "mcp_server")} AS tool, mcp_server AS server,
              duration_ms, started_at, ${IS_ERROR} AS failed, ${ERROR_TEXT} AS error_text
            FROM spans FINAL
            WHERE ${agentSpans(window, true)} AND span_class = 'tool'
          )
          GROUP BY tool, server
          ORDER BY calls DESC, tool, server
          LIMIT ${MAX_TOOLS}`,
        params(projectId, window, { sources }),
      );
      return numbered(rows, "calls", "errors").map(({ has_error, last_error, ...row }) => ({
        ...row,
        last_error: has_error ? last_error : null,
      }));
    },

    async agentToolFailures(projectId, sources, window, perTool, previewChars) {
      const cut = (text: string) => `leftUTF8(${text}, ${previewChars + 1})`;
      const message = `nullIf(multiIf(
          mapContains(attributes, 'error.message'), attributes['error.message'],
          mapContains(attributes, 'exception.message'), attributes['exception.message'], NULL), '')`;
      const rows = await read<{
        tool: string;
        server: string | null;
        trace_id: string;
        span_id: string;
        started: string;
        duration_ms: number;
        error_type: string | null;
        message: string | null;
        input: string | null;
        output: string | null;
      }>(
        `SELECT ${withoutServerPrefix(AGENT_TOOL_NAME, "mcp_server")} AS tool, mcp_server AS server,
            trace_id, span_id, toString(started_at) AS started, duration_ms,
            ${ERROR_TEXT} AS error_type,
            ${cut(message)} AS message,
            ${cut("nullIf(attributes['gen_ai.tool.call.arguments'], '')")} AS input,
            ${cut("nullIf(attributes['gen_ai.tool.call.result'], '')")} AS output
          FROM spans FINAL
          WHERE ${agentSpans(window, true)} AND span_class = 'tool' AND ${IS_ERROR}
          ORDER BY tool, server, started_at DESC, span_id
          LIMIT ${perTool} BY tool, server
          LIMIT ${MAX_TOOLS * perTool}`,
        params(projectId, window, { sources }),
      );
      return rows.map(({ started, ...row }) => ({
        ...row,
        started_at: fromChDateTime(started),
        duration_ms: Number(row.duration_ms),
      }));
    },

    async mcpDailyCalls(projectId, window) {
      const rows = await read<McpSide & { day: number; count: number }>(
        `SELECT assumeNotNull(mcp_server) AS key, assumeNotNull(mcp_role) AS role,
            intDiv(dateDiff('microsecond', {since:DateTime64(6, 'UTC')}, started_at), ${DAY_US}) AS day,
            count() AS count
          FROM spans FINAL
          WHERE ${serverSpans(window)}
          GROUP BY key, role, day
          ORDER BY key, role, day
          LIMIT ${MAX_ROWS}`,
        params(projectId, window),
      );
      return numbered(rows, "day", "count");
    },

    async mcpReach(projectId, window, only) {
      const rows = await read<ReachRow>(
        `SELECT s.server_key AS key, s.server_role AS role, s.tool_name AS tool,
            ${CALLING_AGENT} AS agent, count() AS calls
          FROM (
            SELECT assumeNotNull(mcp_server) AS server_key, assumeNotNull(mcp_role) AS server_role,
              ${withoutServerPrefix(MCP_TOOL_NAME, "mcp_server")} AS tool_name,
              trace_id, parent_span_id, agent_key, caller_agent_key
            FROM spans FINAL WHERE ${serverSpans(window, only)}
          ) AS s
          ${parentJoin(window, only)}
          GROUP BY key, role, tool, agent
          ORDER BY calls DESC, key, role, tool, agent
          LIMIT ${MAX_ROWS}`,
        params(projectId, window, sideParams(only)),
      );
      return numbered(rows, "calls");
    },

    async mcpLastErrors(projectId, window) {
      const rows = await read<McpSide & { newest: [string, string | null] }>(
        `SELECT assumeNotNull(mcp_server) AS key, assumeNotNull(mcp_role) AS role,
            argMax(tuple(${withoutServerPrefix(MCP_TOOL_NAME, "mcp_server")}, ${ERROR_TEXT}), started_at) AS newest
          FROM spans FINAL
          WHERE ${serverSpans(window)} AND ${IS_ERROR}
          GROUP BY key, role
          ORDER BY key, role`,
        params(projectId, window),
      );
      return rows.map(({ newest, ...row }) => ({
        ...row,
        tool: newest[0],
        message: newest[1] ?? null,
      }));
    },

    async mcpServerP50(projectId, only, window) {
      const [row] = await read<{ p50_ms: number | null }>(
        `SELECT if(count() = 0, NULL, quantileExactInclusive(0.5)(duration_ms)) AS p50_ms
          FROM spans FINAL
          WHERE ${serverSpans(window, only)}`,
        params(projectId, window, sideParams(only)),
      );
      return row?.p50_ms ?? null;
    },

    async mcpTopErrors(projectId, only, window) {
      const rows = await read<{ tool: string; message: string; count: number }>(
        `SELECT tool_name AS tool,
            argMax(error_message, (n, last_at)) AS message,
            max(n) AS count
          FROM (
            SELECT ${withoutServerPrefix(MCP_TOOL_NAME, "mcp_server")} AS tool_name,
              assumeNotNull(${ERROR_TEXT}) AS error_message,
              count() AS n, max(started_at) AS last_at
            FROM spans FINAL
            WHERE ${serverSpans(window, only)} AND ${IS_ERROR} AND ${ERROR_TEXT} IS NOT NULL
            GROUP BY tool_name, error_message
          )
          GROUP BY tool
          ORDER BY tool
          LIMIT ${MAX_TOOLS}`,
        params(projectId, window, sideParams(only)),
      );
      return numbered(rows, "count");
    },

    async mcpRecentErrors(projectId, only, window) {
      const rows = await read<{
        tool: string;
        message: string | null;
        agent: string | null;
        started: string;
        trace_id: string;
        span_id: string;
      }>(
        `SELECT s.tool_name AS tool, s.error_text AS message, ${CALLING_AGENT} AS agent,
            toString(s.started_at) AS started, s.trace_id AS trace_id, s.span_id AS span_id
          FROM (
            SELECT ${withoutServerPrefix(MCP_TOOL_NAME, "mcp_server")} AS tool_name,
              ${ERROR_TEXT} AS error_text, started_at, trace_id, span_id, parent_span_id,
              agent_key, caller_agent_key
            FROM spans FINAL WHERE ${serverSpans(window, only)} AND ${IS_ERROR}
          ) AS s
          ${parentJoin(window, only)}
          ORDER BY s.started_at DESC, s.span_id
          LIMIT ${RECENT_ERRORS}`,
        params(projectId, window, sideParams(only)),
      );
      return rows.map(({ started, ...row }) => ({ ...row, started_at: fromChDateTime(started) }));
    },
  };
}

// — Helpers ——————————————————————————————————————————————————————————————————

const CALLING_AGENT = "coalesce(s.agent_key, s.caller_agent_key, p.agent_key, p.caller_agent_key)";

/** The window's agent spans (every agent's, or `{sources}`); one environment's traces when set. */
function agentSpans(window: EntityWindow, sources = false): string {
  const agent = sources ? "agent_key IN {sources:Array(String)}" : "agent_key IS NOT NULL";
  const environment = window.environment
    ? ` AND trace_id IN (
        SELECT trace_id FROM traces FINAL
        WHERE project_id = {projectId:String} AND environment = {environment:String}
          AND started_at >= {environmentSince:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}
      )`
    : "";
  return `project_id = {projectId:String} AND ${agent}
    AND started_at >= {since:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}${environment}`;
}

/** The window's MCP spans (one server side's when `only` is set); one environment's when set. */
function serverSpans(window: EntityWindow, only?: McpSide): string {
  const server = only
    ? "mcp_server = {key:String} AND mcp_role = {role:String}"
    : "mcp_server IS NOT NULL";
  const environment = window.environment ? ` AND ${ENVIRONMENT} = {environment:String}` : "";
  return `project_id = {projectId:String} AND ${server}
    AND started_at >= {since:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}${environment}`;
}

/** The parent span of each span `s` (its agent and caller), from the spans of the same traces. */
function parentJoin(window: EntityWindow, only?: McpSide): string {
  return `LEFT JOIN (
      SELECT trace_id, span_id, agent_key, caller_agent_key
      FROM spans FINAL
      WHERE project_id = {projectId:String} AND started_at >= {parentSince:DateTime64(6, 'UTC')}
        AND trace_id IN (SELECT trace_id FROM spans FINAL WHERE ${serverSpans(window, only)})
    ) AS p ON p.trace_id = s.trace_id AND p.span_id = s.parent_span_id`;
}

import type { McpRole } from "@/lib/ingest/otlp/dimensions";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { AgentToolEntry, AgentToolFailure } from "./agents-model";
import { clickHouseEntityReads, type EntityReads, type ReachRow } from "./clickhouse-entities";
import { clickHouseAgentMcpCalls } from "./clickhouse-mcp";
import { dailySeries, windowDays } from "./days";

/**
 * What the Agents and MCP servers pages read beyond `views/agents` and
 * `views/mcp-servers` (RP-28, the approved RP-25 design): the MCP servers each
 * agent calls, a server's calls per day for the sparklines, an agent's tools with their MCP server, the tools
 * and agents of each server, and the error text of failed calls.
 *
 * The error text is the span's `error.type` attribute, the one error field a
 * span row keeps (`SAFE_ATTRIBUTE_KEYS` in `lib/ingest/otlp/span-rows.ts`)
 * and the one the Traces span inspector shows. The span status message is not
 * stored, so a failed call without `error.type` has no text.
 *
 * Each read takes its rows from ClickHouse (`clickhouse-entities.ts`, RTL-2248).
 */

export interface EntityWindow {
  since: Date;
  /** Exclusive. */
  until: Date;
  environment?: string | null;
}

/** The calls of one agent to one MCP server. */
export interface AgentMcpCalls {
  /** The agent's key after merges; null when neither the span nor its parent names one. */
  agent: string | null;
  server: string;
  calls: number;
  errors: number;
}

export interface McpServerExtras {
  /** Calls per day of the window, oldest first. */
  daily: number[];
  /** Tool names without the server prefix, busiest first. */
  tools: string[];
  /** Agent keys that call the server, busiest first. */
  agents: string[];
  /** The newest failed call's tool and `error.type`; null with no failure or no text. */
  lastError: { tool: string; message: string } | null;
}

export interface McpToolErrors {
  /** The most frequent `error.type` of the tool's failed calls, and how many carried it. */
  topError: { message: string; count: number } | null;
  /** Agent keys that call the tool, busiest first. */
  callers: string[];
}

export interface McpRecentError {
  tool: string;
  /** `error.type`; null when the span kept none. */
  message: string | null;
  agent: string | null;
  at: Date;
  traceId: string;
  /** The failed span: the link opens this step of the trace. */
  spanId: string;
}

export interface McpServerDetailExtras {
  /** The median call latency, beside the p95 `views/mcp-servers` reads. */
  p50Ms: number;
  tools: Map<string, McpToolErrors>;
  /** The newest failed calls, newest first. */
  recent: McpRecentError[];
}

/** The Postgres handle the callers pass; the reads no longer use it (they read ClickHouse). */
type ReadDb = unknown;

/** The newest failed calls kept per tool of an agent. */
export const FAILED_CALLS_PER_TOOL = 5;
/** The characters of a failed call's input, output or message that the agent page shows. */
export const FAILURE_PREVIEW_CHARS = 600;

async function clickHouseReads(): Promise<EntityReads> {
  return clickHouseEntityReads(await telemetryReadClient());
}

/** How many MCP servers each agent calls, by agent key. Merged keys read as their target. */
export async function countAgentMcpServers(
  projectId: string,
  window: EntityWindow,
  merges: ReadonlyMap<string, string>,
  _db?: ReadDb,
): Promise<Map<string, number>> {
  const rows = await (await clickHouseReads()).agentMcpServerCounts(projectId, window, merges);
  return new Map(rows.map((row) => [row.key, Number(row.count)]));
}

/** Who calls which MCP server, busiest first. Merged keys read as their target. */
export async function listAgentMcpCalls(
  projectId: string,
  window: EntityWindow,
  merges: ReadonlyMap<string, string>,
  _db?: ReadDb,
): Promise<AgentMcpCalls[]> {
  return clickHouseAgentMcpCalls(await telemetryReadClient())(projectId, window, merges);
}

/** One agent's tools with the MCP server each belongs to and the newest error text. */
export async function listAgentTools(
  projectId: string,
  sources: readonly string[],
  window: EntityWindow,
  _db?: ReadDb,
): Promise<AgentToolEntry[]> {
  const rows = await (await clickHouseReads()).agentTools(projectId, sources, window);
  return rows.map((row) => {
    const calls = Number(row.calls);
    const errors = Number(row.errors);
    return {
      tool: row.tool,
      server: row.server,
      calls,
      errors,
      errorRate: calls > 0 ? errors / calls : 0,
      p95Ms: Math.round(Number(row.p95_ms ?? 0) * 100) / 100,
      lastError: row.last_error,
    };
  });
}

/**
 * The newest failed calls of each of an agent's tools: the error, a preview of the
 * input and output the span captured, and the span, so the page can open it in its trace.
 */
export async function listAgentToolFailures(
  projectId: string,
  sources: readonly string[],
  window: EntityWindow,
  _db?: ReadDb,
): Promise<AgentToolFailure[]> {
  const rows = await (await clickHouseReads()).agentToolFailures(
    projectId,
    sources,
    window,
    FAILED_CALLS_PER_TOOL,
    FAILURE_PREVIEW_CHARS,
  );
  return rows.map((row) => ({
    tool: row.tool,
    server: row.server,
    traceId: row.trace_id,
    spanId: row.span_id,
    at: new Date(row.started_at),
    durationMs: Math.round(Number(row.duration_ms) * 100) / 100,
    errorType: row.error_type,
    message: preview(row.message),
    input: preview(row.input),
    output: preview(row.output),
  }));
}

/** Text cut to the preview length, with an ellipsis where it was cut. */
function preview(text: string | null): string | null {
  if (!text) return null;
  return text.length > FAILURE_PREVIEW_CHARS ? `${text.slice(0, FAILURE_PREVIEW_CHARS)}…` : text;
}

/** Per server and side (`<key>|<role>`): calls per day, tools, calling agents and the newest error. */
export async function listMcpServerExtras(
  projectId: string,
  window: EntityWindow,
  _db?: ReadDb,
): Promise<Map<string, McpServerExtras>> {
  const ch = await clickHouseReads();
  const [daily, reach, errors] = await Promise.all([
    ch.mcpDailyCalls(projectId, window),
    ch.mcpReach(projectId, window),
    ch.mcpLastErrors(projectId, window),
  ]);
  const days = dailySeries(
    daily.map((row) => ({ ...row, key: mcpServerId(row.key, row.role) })),
    windowDays(window),
  );
  const out = new Map<string, McpServerExtras>();
  const entry = (id: string) => {
    let found = out.get(id);
    if (!found) {
      found = {
        daily: days.get(id) ?? new Array(windowDays(window)).fill(0),
        tools: [],
        agents: [],
        lastError: null,
      };
      out.set(id, found);
    }
    return found;
  };
  for (const [id, values] of days) entry(id).daily = values;
  const byServer = groupReach(reach, (row) => mcpServerId(row.key, row.role));
  for (const [id, rows] of byServer) {
    entry(id).tools = busiest(rows, (row) => row.tool);
    entry(id).agents = busiest(rows, (row) => row.agent);
  }
  for (const row of errors) {
    if (row.message)
      entry(mcpServerId(row.key, row.role)).lastError = { tool: row.tool, message: row.message };
  }
  return out;
}

/** One server side's p50, its tools' top error and callers, and its newest failed calls. */
export async function getMcpServerDetailExtras(
  projectId: string,
  ref: { key: string; role: McpRole },
  window: EntityWindow,
  _db?: ReadDb,
): Promise<McpServerDetailExtras> {
  const ch = await clickHouseReads();
  const [p50, reach, top, recent] = await Promise.all([
    ch.mcpServerP50(projectId, ref, window),
    ch.mcpReach(projectId, window, ref),
    ch.mcpTopErrors(projectId, ref, window),
    ch.mcpRecentErrors(projectId, ref, window),
  ]);
  const tools = new Map<string, McpToolErrors>();
  for (const [tool, rows] of groupReach(reach, (row) => row.tool)) {
    tools.set(tool, { topError: null, callers: busiest(rows, (row) => row.agent) });
  }
  for (const row of top) {
    const found = tools.get(row.tool) ?? { topError: null, callers: [] };
    tools.set(row.tool, { ...found, topError: { message: row.message, count: Number(row.count) } });
  }
  return {
    p50Ms: Math.round(Number(p50 ?? 0) * 100) / 100,
    tools,
    recent: recent.map((row) => ({
      tool: row.tool,
      message: row.message,
      agent: row.agent,
      at: new Date(row.started_at),
      traceId: row.trace_id,
      spanId: row.span_id,
    })),
  };
}

/** The extras' map key for a server side. */
export function mcpServerId(key: string, role: string): string {
  return `${key}|${role}`;
}

// — Helpers ——————————————————————————————————————————————————————————————————

function groupReach(
  rows: readonly ReachRow[],
  by: (row: ReachRow) => string,
): Map<string, ReachRow[]> {
  const out = new Map<string, ReachRow[]>();
  for (const row of rows) out.set(by(row), [...(out.get(by(row)) ?? []), row]);
  return out;
}

/** The distinct values of `pick`, busiest first; nulls dropped. */
function busiest(rows: readonly ReachRow[], pick: (row: ReachRow) => string | null): string[] {
  const calls = new Map<string, number>();
  for (const row of rows) {
    const value = pick(row);
    if (value !== null) calls.set(value, (calls.get(value) ?? 0) + Number(row.calls));
  }
  return [...calls].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value]) => value);
}

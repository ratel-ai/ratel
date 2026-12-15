import type { ClickHouseClient } from "@clickhouse/client";
import { sql } from "drizzle-orm";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import { chTime, readRows } from "./clickhouse-read";
import type { EntityWindow } from "./queries";

/**
 * The systems of the Overview map that are not agents or MCP servers, read from the spans: the
 * LLM providers (the `llm_call` spans by `provider_name`) and the MCP clients (the provided MCP
 * spans by `mcp_client`, FCI-90). Each read has a Postgres and a ClickHouse form with the same
 * rows; `topology-reads.ts` picks the store.
 *
 * The agent of an LLM call is the span's own, else its caller's. The reads return raw keys: the
 * map applies the merges of the agents.
 *
 * The cost of an agent's calls is the price ingest gave each LLM span: the same price as the
 * call's row of the cost pipeline (`event_metrics`, the span's `event_id`). The pipeline itself is
 * in Postgres and knows no agent, and under ClickHouse Postgres has no span to find one in.
 */

/** The LLM calls of one agent (null: none named) to one provider. */
export interface ProviderCalls {
  agent: string | null;
  provider: string;
  calls: number;
  errors: number;
  /** USD of the priced calls; null: none priced. */
  costUsd: number | null;
}

/** One provider over all its calls. */
export interface ProviderStats {
  provider: string;
  calls: number;
  errors: number;
  p95Ms: number;
}

/** The calls of one MCP client to one MCP server, as the server recorded them. */
export interface ClientCalls {
  client: string;
  server: string;
  calls: number;
  errors: number;
}

export interface SystemsRows {
  providers: ProviderStats[];
  providerCalls: ProviderCalls[];
  clients: ClientCalls[];
}

export type SystemsSource = (projectId: string, window: EntityWindow) => Promise<SystemsRows>;

type ReadDb = Pick<ReturnType<typeof getDb>, "execute">;

/** The read limit of each grouping: far more than the map draws. */
const MAX_ROWS = 2_000;

/**
 * The systems rows from Postgres, or from ClickHouse when the trace reads use it
 * (`telemetryReadClient`, as `listAgentMcpCalls`): with ClickHouse as the only store, Postgres
 * holds no span.
 */
export function postgresSystems(db: ReadDb): SystemsSource {
  return async (projectId, window) => {
    const client = await telemetryReadClient();
    if (client) return clickHouseSystems(client)(projectId, window);
    const scope = sql`s.project_id = ${projectId}
      and s.started_at >= ${window.since.toISOString()}::timestamptz
      and s.started_at < ${window.until.toISOString()}::timestamptz`;
    const failed = sql`(s.status_code = 2 or s.attributes ? 'error.type')`;
    const [providers, providerCalls, clients] = await Promise.all([
      db.execute(sql`
        select s.provider_name as provider, count(*)::int as calls,
          (count(*) filter (where ${failed}))::int as errors,
          coalesce(percentile_cont(0.95) within group (order by s.duration_ms), 0)::float8 as p95_ms
        from otel_spans s
        where ${scope} and s.span_class = 'llm_call' and s.provider_name is not null
        group by 1 order by calls desc, provider limit ${MAX_ROWS}`),
      db.execute(sql`
        select coalesce(s.agent_key, s.caller_agent_key) as agent, s.provider_name as provider,
          count(*)::int as calls, (count(*) filter (where ${failed}))::int as errors,
          sum(s.cost_usd)::float8 as cost
        from otel_spans s
        where ${scope} and s.span_class = 'llm_call' and s.provider_name is not null
        group by 1, 2 order by calls desc, provider limit ${MAX_ROWS}`),
      db.execute(sql`
        select s.mcp_client as client, s.mcp_server as server, count(*)::int as calls,
          (count(*) filter (where ${failed}))::int as errors
        from otel_spans s
        where ${scope} and s.mcp_server is not null and s.mcp_role = 'provided'
          and s.mcp_client is not null
        group by 1, 2 order by calls desc, client, server limit ${MAX_ROWS}`),
    ]);
    return systemsOf(rowsOf(providers), rowsOf(providerCalls), rowsOf(clients));
  };
}

/** The systems rows from ClickHouse: the same groupings over `spans FINAL`. */
export function clickHouseSystems(client: ClickHouseClient): SystemsSource {
  return async (projectId, window) => {
    const params = {
      projectId,
      since: chTime(window.since),
      until: chTime(window.until),
    };
    const [providers, providerCalls, clients] = await Promise.all([
      readRows<RawRow>(
        client,
        `SELECT assumeNotNull(provider_name) AS provider, count() AS calls,
          countIf(${CH_FAILED}) AS errors, quantileExactInclusive(0.95)(duration_ms) AS p95_ms
        FROM spans FINAL
        WHERE ${CH_SCOPE} AND span_class = 'llm_call' AND provider_name IS NOT NULL
        GROUP BY provider ORDER BY calls DESC, provider LIMIT ${MAX_ROWS}`,
        params,
      ),
      readRows<RawRow>(
        client,
        `SELECT coalesce(agent_key, caller_agent_key) AS agent, assumeNotNull(provider_name) AS provider,
          count() AS calls, countIf(${CH_FAILED}) AS errors,
          if(countIf(cost_usd IS NOT NULL) = 0, NULL, toFloat64(sumIf(cost_usd, cost_usd IS NOT NULL))) AS cost
        FROM spans FINAL
        WHERE ${CH_SCOPE} AND span_class = 'llm_call' AND provider_name IS NOT NULL
        GROUP BY agent, provider ORDER BY calls DESC, provider LIMIT ${MAX_ROWS}`,
        params,
      ),
      readRows<RawRow>(
        client,
        `SELECT assumeNotNull(mcp_client) AS client, assumeNotNull(mcp_server) AS server,
          count() AS calls, countIf(${CH_FAILED}) AS errors
        FROM spans FINAL
        WHERE ${CH_SCOPE} AND mcp_server IS NOT NULL AND mcp_role = 'provided'
          AND mcp_client IS NOT NULL
        GROUP BY client, server ORDER BY calls DESC, client, server LIMIT ${MAX_ROWS}`,
        params,
      ),
    ]);
    return systemsOf(providers, providerCalls, clients);
  };
}

// — Helpers ——————————————————————————————————————————————————————————————————

interface RawRow {
  agent?: string | null;
  provider?: string;
  client?: string;
  server?: string;
  calls: number | string;
  errors: number | string;
  p95_ms?: number | string | null;
  cost?: number | string | null;
}

const CH_SCOPE = `project_id = {projectId:String}
  AND started_at >= {since:DateTime64(6, 'UTC')} AND started_at < {until:DateTime64(6, 'UTC')}`;
const CH_FAILED = `(status_code = 2 OR has(attributes.keys, 'error.type'))`;

function systemsOf(
  providers: readonly RawRow[],
  providerCalls: readonly RawRow[],
  clients: readonly RawRow[],
): SystemsRows {
  return {
    providers: providers.map((row) => ({
      provider: String(row.provider),
      calls: Number(row.calls),
      errors: Number(row.errors),
      p95Ms: Math.round(Number(row.p95_ms ?? 0) * 100) / 100,
    })),
    providerCalls: providerCalls.map((row) => ({
      agent: row.agent ?? null,
      provider: String(row.provider),
      calls: Number(row.calls),
      errors: Number(row.errors),
      costUsd: row.cost === null || row.cost === undefined ? null : Number(row.cost),
    })),
    clients: clients.map((row) => ({
      client: String(row.client),
      server: String(row.server),
      calls: Number(row.calls),
      errors: Number(row.errors),
    })),
  };
}

function rowsOf(result: unknown): RawRow[] {
  return (Array.isArray(result) ? result : (result as { rows: RawRow[] }).rows) as RawRow[];
}

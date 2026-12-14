import type { ClickHouseClient } from "@clickhouse/client";
import { and, eq, inArray } from "drizzle-orm";
import type { SkillRunCount } from "@/lib/ingest/catalogs/queries";
import {
  TELEMETRY_DECLARED_TOOLS_LIMIT,
  type TelemetryDeclaredTool,
} from "@/lib/ingest/catalogs/telemetry-declared-tools";
import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import type {
  RuntimeEventClientDropGroup,
  RuntimeEventFacets,
  RuntimeEventFilters,
  RuntimeEventRow,
  RuntimeEventsDb,
  RuntimeSourceStatus,
} from "@/lib/ingest/runtime-events/queries";
import { listRuntimeEventFacets } from "@/lib/ingest/runtime-events/queries";
import { runtimeEventSources } from "@/lib/ingest/runtime-events/schema";
import type {
  RuntimeEventCount,
  RuntimeEventCountFilters,
  ToolCallStat,
  ToolCallStatsFilters,
} from "@/lib/ingest/runtime-events/tool-call-stats";
import {
  chTraceEventColumns,
  fromChTraceEvent,
  type TraceEventColumn,
} from "@/lib/ingest/trace-events/clickhouse-read";
import {
  all,
  type ChSql,
  ch,
  chRows,
  fromChDateTime,
  raw,
} from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";

/**
 * The MCP operations' reads of `trace_events` and `trace_event_hits` on ClickHouse (ADR-0025,
 * RTL-2268). Each gives what its Postgres read in `ingest/runtime-events` or
 * `ingest/trace-events/queries.ts` gives; `onTraceStore` picks the store, so without ClickHouse
 * the Postgres read runs as before. The sources (`runtime_event_sources`) stay in Postgres.
 */

/** `ch` when the trace reads use ClickHouse, else `pg`. */
export async function onTraceStore<T>(
  pg: () => Promise<T>,
  chRead: (client: ClickHouseClient) => Promise<T>,
): Promise<T> {
  const client = await telemetryReadClient();
  return client ? chRead(client) : pg();
}

const DAY_MS = 86_400_000;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEARCH_TYPES = ["search", "skill_search", "gateway_search"];
const ERROR_TYPES = ["invoke_error", "gateway_error", "upstream_error"];

/** Postgres `payload ->> key`: a string as is, another value as its JSON text, null for JSON null. */
function payloadText(key: string): ChSql {
  return ch`multiIf(JSONType(payload, ${key}) = 'String', JSONExtractString(payload, ${key}),
    JSONType(payload, ${key}) IN ('Null', 'Missing'), NULL, JSONExtractRaw(payload, ${key}))`;
}

function pageSize(limit: number | undefined, fallback = DEFAULT_LIMIT): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
}

function windowOf(filters: { since?: Date; until?: Date }): ChSql[] {
  return [
    ...(filters.since ? [ch`event_time >= ${filters.since}`] : []),
    ...(filters.until ? [ch`event_time < ${filters.until}`] : []),
  ];
}

// --- Settings › Developer: the SDK's events -------------------------------------------------

const ROW_COLUMNS = [
  "id",
  "eventId",
  "type",
  "sourceId",
  "occurredAt",
  "receivedAt",
  "invocationId",
  "traceId",
  "spanId",
  "toolId",
  "skillId",
  "query",
  "origin",
  "tookMs",
  "errorMessage",
  "topK",
  "hitCount",
  "server",
  "inputTokens",
  "outputTokens",
  "costUsd",
  "payload",
] as const satisfies readonly TraceEventColumn[];

type Source = { sourceId: string; lastSeenAt: Date };

function statusOf(lastSeenAt: Date | null, now: Date): RuntimeSourceStatus {
  if (!lastSeenAt) return "unknown";
  if (lastSeenAt.getTime() < now.getTime() - 30 * DAY_MS) return "dormant";
  if (lastSeenAt.getTime() < now.getTime() - 7 * DAY_MS) return "stale";
  return "active";
}

async function sourcesOf(
  db: RuntimeEventsDb,
  projectId: string,
  sourceIds?: readonly string[],
): Promise<Map<string, Date>> {
  if (sourceIds && sourceIds.length === 0) return new Map();
  const rows: Source[] = await db
    .select({ sourceId: runtimeEventSources.sourceId, lastSeenAt: runtimeEventSources.lastSeenAt })
    .from(runtimeEventSources)
    .where(
      and(
        eq(runtimeEventSources.projectId, projectId),
        sourceIds ? inArray(runtimeEventSources.sourceId, [...sourceIds]) : undefined,
      ),
    );
  return new Map(rows.map((row) => [row.sourceId, row.lastSeenAt]));
}

async function withSources(
  db: RuntimeEventsDb,
  projectId: string,
  rows: Record<string, unknown>[],
  now: Date,
): Promise<RuntimeEventRow[]> {
  const events = rows.map((row) => fromChTraceEvent(row, ROW_COLUMNS));
  const sources = await sourcesOf(db, projectId, [
    ...new Set(events.flatMap((event) => (event.sourceId ? [event.sourceId] : []))),
  ]);
  return events.map((event) => {
    const lastSeenAt = event.sourceId ? (sources.get(event.sourceId) ?? null) : null;
    return {
      id: event.id,
      eventId: event.eventId,
      type: event.type,
      sourceId: event.sourceId,
      sourceStatus: statusOf(lastSeenAt, now),
      sourceLastSeenAt: lastSeenAt,
      occurredAt: event.occurredAt,
      receivedAt: event.receivedAt,
      invocationId: event.invocationId,
      traceId: event.traceId,
      spanId: event.spanId,
      toolId: event.toolId,
      skillId: event.skillId,
      query: event.query,
      origin: event.origin,
      tookMs: event.tookMs,
      errorMessage: event.errorMessage,
      topK: event.topK,
      hitCount: event.hitCount,
      server: event.server,
      inputTokens: event.inputTokens,
      outputTokens: event.outputTokens,
      costUsd: event.costUsd,
      payload: event.payload,
    };
  });
}

/** `listRuntimeEvents` on ClickHouse: the dormant sources' events are left out unless one is asked for. */
export async function listRuntimeEventsCh(
  client: ClickHouseClient,
  db: RuntimeEventsDb,
  projectId: string,
  filters: RuntimeEventFilters = {},
): Promise<RuntimeEventRow[]> {
  const now = filters.now ?? new Date();
  const dormantCutoff = now.getTime() - 30 * DAY_MS;
  const dormant = filters.sourceId
    ? []
    : [...(await sourcesOf(db, projectId)).entries()]
        .filter(([, lastSeenAt]) => lastSeenAt.getTime() < dormantCutoff)
        .map(([sourceId]) => sourceId);
  const rows = await chRows<Record<string, unknown>>(
    client,
    ch`SELECT ${chTraceEventColumns(ROW_COLUMNS)} FROM trace_events FINAL
      WHERE ${all(
        ch`project_id = ${projectId} AND ingest_source = 'runtime'`,
        filters.type ? ch`type = ${filters.type}` : undefined,
        filters.sourceId ? ch`source_id = ${filters.sourceId}` : undefined,
        ...windowOf(filters),
        dormant.length > 0 ? ch`(source_id IS NULL OR source_id NOT IN ${dormant})` : undefined,
      )}
      ORDER BY event_time DESC, id DESC
      LIMIT ${raw(String(pageSize(filters.limit)))}`,
  );
  return withSources(db, projectId, rows, now);
}

/** `countRuntimeEvents` on ClickHouse. */
export async function countRuntimeEventsCh(
  client: ClickHouseClient,
  projectId: string,
  filters: Omit<RuntimeEventFilters, "now" | "limit" | "type"> = {},
): Promise<number> {
  const [row] = await chRows<{ n: number }>(
    client,
    ch`SELECT count() AS n FROM trace_events FINAL
      WHERE ${all(
        ch`project_id = ${projectId} AND ingest_source = 'runtime'`,
        filters.sourceId ? ch`source_id = ${filters.sourceId}` : undefined,
        ...windowOf(filters),
      )}`,
  );
  return Number(row?.n ?? 0);
}

/** `getRuntimeEvent` on ClickHouse: by its id or its SDK event id. */
export async function getRuntimeEventCh(
  client: ClickHouseClient,
  db: RuntimeEventsDb,
  projectId: string,
  identifier: string,
): Promise<RuntimeEventRow | null> {
  const rows = await chRows<Record<string, unknown>>(
    client,
    ch`SELECT ${chTraceEventColumns(ROW_COLUMNS)} FROM trace_events FINAL
      WHERE project_id = ${projectId} AND ingest_source = 'runtime'
        AND ${UUID_PATTERN.test(identifier) ? ch`(id = ${identifier.toLowerCase()} OR event_id = ${identifier})` : ch`event_id = ${identifier}`}
      LIMIT 1`,
  );
  const [row] = await withSources(db, projectId, rows, new Date());
  return row ?? null;
}

const DROPPED = ch`ifNull(toInt64OrNull(${payloadText("dropped_count")}), 0)`;

/** `summarizeRuntimeEventClientDrops` on ClickHouse. */
export async function summarizeRuntimeEventClientDropsCh(
  client: ClickHouseClient,
  projectId: string,
  filters: Omit<RuntimeEventFilters, "now" | "type"> = {},
): Promise<RuntimeEventClientDropGroup[]> {
  const rows = await chRows<{
    sourceId: string | null;
    reason: string | null;
    droppedCount: number;
    windowCount: number;
    last: string;
  }>(
    client,
    ch`SELECT source_id AS sourceId, ${payloadText("reason")} AS reason,
        toInt64(sum(${DROPPED})) AS droppedCount, toInt64(count()) AS windowCount,
        toString(max(event_time)) AS last
      FROM trace_events FINAL
      WHERE ${all(
        ch`project_id = ${projectId} AND ingest_source = 'runtime' AND type = 'events_dropped'`,
        filters.sourceId ? ch`source_id = ${filters.sourceId}` : undefined,
        ...windowOf(filters),
      )}
      GROUP BY sourceId, reason
      ORDER BY droppedCount DESC, sourceId ASC NULLS LAST, reason ASC NULLS LAST
      LIMIT ${raw(String(pageSize(filters.limit)))}`,
  );
  return rows.map(({ last, ...row }) => ({ ...row, lastDropAt: fromChDateTime(last) }));
}

/** `sumRuntimeEventClientDrops` on ClickHouse. */
export async function sumRuntimeEventClientDropsCh(
  client: ClickHouseClient,
  projectId: string,
  filters: Omit<RuntimeEventFilters, "now" | "type" | "limit"> = {},
): Promise<number> {
  const [row] = await chRows<{ dropped: number }>(
    client,
    ch`SELECT toInt64(sum(${DROPPED})) AS dropped FROM trace_events FINAL
      WHERE ${all(
        ch`project_id = ${projectId} AND ingest_source = 'runtime' AND type = 'events_dropped'`,
        filters.sourceId ? ch`source_id = ${filters.sourceId}` : undefined,
        ...windowOf(filters),
      )}`,
  );
  return Number(row?.dropped ?? 0);
}

/** `listRuntimeEventFacets` with the types from ClickHouse and the sources from Postgres. */
export async function listRuntimeEventFacetsCh(
  client: ClickHouseClient,
  db: RuntimeEventsDb,
  projectId: string,
  options: { now?: Date } = {},
): Promise<RuntimeEventFacets> {
  const now = options.now ?? new Date();
  const [types, { sources }] = await Promise.all([
    chRows<{ type: string }>(
      client,
      ch`SELECT DISTINCT type FROM trace_events FINAL
        WHERE project_id = ${projectId} AND ingest_source = 'runtime'
          AND event_time >= ${new Date(now.getTime() - 30 * DAY_MS)}
        ORDER BY type`,
    ),
    // The sources read only Postgres; the types it also reads are replaced by ClickHouse's.
    listRuntimeEventFacets(projectId, { now }, db),
  ]);
  return { types: types.map(({ type }) => type), sources };
}

/** `countRuntimeEventsByTypeAndSubject` on ClickHouse. */
export async function countRuntimeEventsByTypeAndSubjectCh(
  client: ClickHouseClient,
  projectId: string,
  filters: RuntimeEventCountFilters,
): Promise<RuntimeEventCount[]> {
  return chRows<RuntimeEventCount>(
    client,
    ch`SELECT type, coalesce(tool_id, skill_id, server) AS subject, toInt64(count()) AS count
      FROM trace_events FINAL
      WHERE ${all(
        ch`project_id = ${projectId} AND ingest_source = 'runtime'`,
        filters.type ? ch`type = ${filters.type}` : undefined,
        filters.sourceId ? ch`source_id = ${filters.sourceId}` : undefined,
        ...windowOf(filters),
      )}
      GROUP BY type, subject
      ORDER BY count DESC, type ASC, subject ASC NULLS FIRST
      LIMIT ${raw(String(pageSize(filters.limit)))}`,
  );
}

/** `listToolCallStats` on ClickHouse: `quantileExactInclusive` is Postgres's `percentile_cont`. */
export async function listToolCallStatsCh(
  client: ClickHouseClient,
  projectId: string,
  filters: ToolCallStatsFilters,
): Promise<ToolCallStat[]> {
  const rows = await chRows<{
    toolId: string;
    calls: number;
    errors: number;
    p50: number | null;
    p95: number | null;
    sdkCalls: number;
    otlpCalls: number;
  }>(
    client,
    ch`SELECT assumeNotNull(tool_id) AS toolId, toInt64(count()) AS calls,
        toInt64(countIf(type = 'invoke_error')) AS errors,
        if(count(took_ms) = 0, NULL, quantileExactInclusive(0.5)(took_ms)) AS p50,
        if(count(took_ms) = 0, NULL, quantileExactInclusive(0.95)(took_ms)) AS p95,
        toInt64(countIf(ingest_source = 'runtime')) AS sdkCalls,
        toInt64(countIf(ifNull(ingest_source, '') != 'runtime')) AS otlpCalls
      FROM trace_events FINAL
      WHERE ${all(
        ch`project_id = ${projectId} AND type IN ('invoke_end', 'invoke_error')
          AND tool_id IS NOT NULL`,
        filters.toolId ? ch`tool_id = ${filters.toolId}` : undefined,
        ...windowOf(filters),
      )}
      GROUP BY tool_id
      ORDER BY calls DESC, toolId ASC
      LIMIT ${raw(String(pageSize(filters.limit)))}`,
  );
  return rows.map(({ p50, p95, ...row }) => ({
    ...row,
    p50Ms: p50 === null ? null : Math.round(Number(p50)),
    p95Ms: p95 === null ? null : Math.round(Number(p95)),
  }));
}

// --- The joins: what to fix -------------------------------------------------------------------

/** `listSkillsSearchedButNeverInvoked` on ClickHouse. */
export async function listSkillsSearchedButNeverInvokedCh(
  client: ClickHouseClient,
  projectId: string,
  opts: { endUserId?: string } = {},
): Promise<Array<{ skillId: string; searchAppearances: number }>> {
  const user = (column: string) =>
    opts.endUserId ? ch`AND ${raw(column)} = ${opts.endUserId}` : raw("");
  return chRows(
    client,
    ch`SELECT target_id AS skillId, toInt64(count()) AS searchAppearances
      FROM trace_event_hits FINAL
      WHERE project_id = ${projectId} AND target_type = 'skill' ${user("end_user_id")}
        AND target_id NOT IN (
          SELECT assumeNotNull(skill_id) FROM trace_events FINAL
          WHERE project_id = ${projectId} AND type = 'skill_invoke' AND skill_id IS NOT NULL
            ${user("end_user_id")})
      GROUP BY target_id
      ORDER BY searchAppearances DESC, skillId ASC`,
  );
}

/** `listTopErroringTools` on ClickHouse. */
export async function listTopErroringToolsCh(
  client: ClickHouseClient,
  projectId: string,
  opts: { since?: Date; limit?: number; endUserId?: string } = {},
): Promise<Array<{ toolId: string; errors: number }>> {
  return chRows(
    client,
    ch`SELECT assumeNotNull(tool_id) AS toolId, toInt64(count()) AS errors
      FROM trace_events FINAL
      WHERE ${all(
        ch`project_id = ${projectId} AND type IN ${ERROR_TYPES} AND tool_id IS NOT NULL`,
        opts.since ? ch`event_time >= ${opts.since}` : undefined,
        opts.endUserId ? ch`end_user_id = ${opts.endUserId}` : undefined,
      )}
      GROUP BY tool_id
      ORDER BY errors DESC, toolId ASC
      LIMIT ${raw(String(Math.max(0, Math.floor(opts.limit ?? 20))))}`,
  );
}

/** `listSearchQueriesForSkillHit` on ClickHouse. */
export async function listSearchQueriesForSkillHitCh(
  client: ClickHouseClient,
  projectId: string,
  skillId: string,
  limit = 8,
  opts: { endUserId?: string } = {},
): Promise<string[]> {
  const rows = await chRows<{ query: string }>(
    client,
    ch`SELECT e.query AS query, count() AS appearances
      FROM (SELECT trace_event_id FROM trace_event_hits FINAL
          WHERE ${all(
            ch`project_id = ${projectId} AND target_type = 'skill' AND target_id = ${skillId}`,
            opts.endUserId ? ch`end_user_id = ${opts.endUserId}` : undefined,
          )}) AS h
        INNER JOIN (SELECT id, assumeNotNull(query) AS query FROM trace_events FINAL
          WHERE project_id = ${projectId} AND query IS NOT NULL) AS e ON e.id = h.trace_event_id
      GROUP BY e.query
      ORDER BY appearances DESC, query ASC
      LIMIT ${raw(String(Math.max(0, Math.floor(limit))))}`,
  );
  return rows.map((row) => row.query);
}

/** `listTopSearchQueries` on ClickHouse. */
export async function listTopSearchQueriesCh(
  client: ClickHouseClient,
  projectId: string,
  opts: { since?: Date; limit?: number; endUserId?: string } = {},
): Promise<Array<{ query: string; searches: number }>> {
  const since = opts.since ?? new Date(Date.now() - 7 * DAY_MS);
  return chRows(
    client,
    ch`SELECT assumeNotNull(query) AS query, toInt64(count()) AS searches
      FROM trace_events FINAL
      WHERE ${all(
        ch`project_id = ${projectId} AND type IN ${SEARCH_TYPES} AND query IS NOT NULL`,
        ch`event_time >= ${since}`,
        opts.endUserId ? ch`end_user_id = ${opts.endUserId}` : undefined,
      )}
      GROUP BY query
      ORDER BY searches DESC, query ASC
      LIMIT ${raw(String(Math.max(0, Math.floor(opts.limit ?? 50))))}`,
  );
}

// --- The catalog: skill runs and the tools telemetry declared ---------------------------------

/** `listSkillRunCounts` on ClickHouse. */
export async function listSkillRunCountsCh(
  client: ClickHouseClient,
  projectId: string,
): Promise<SkillRunCount[]> {
  const rows = await chRows<{ skillId: string; runs: number; last: string }>(
    client,
    ch`SELECT assumeNotNull(skill_id) AS skillId, toInt64(count()) AS runs,
        toString(max(event_time)) AS last
      FROM trace_events FINAL
      WHERE project_id = ${projectId} AND type = 'skill_invoke' AND skill_id IS NOT NULL
      GROUP BY skill_id
      ORDER BY skillId ASC`,
  );
  return rows.map(({ last, ...row }) => ({ ...row, lastRunAt: fromChDateTime(last) }));
}

/** `listTelemetryDeclaredTools` on ClickHouse: the `menu` names of the last 30 days' model calls. */
export async function listTelemetryDeclaredToolsCh(
  client: ClickHouseClient,
  projectId: string,
  options: { now?: Date } = {},
): Promise<TelemetryDeclaredTool[]> {
  const since = new Date((options.now ?? new Date()).getTime() - 30 * DAY_MS);
  const rows = await chRows<{ name: string; last: string; modelCalls: number }>(
    client,
    ch`SELECT tool AS name, toString(max(assumeNotNull(occurred_at))) AS last,
        toInt64(count()) AS modelCalls
      FROM trace_events FINAL
      ARRAY JOIN JSONExtract(payload, 'menu', 'Array(String)') AS tool
      WHERE project_id = ${projectId} AND type = ${OTLP_MODEL_CALL}
        AND occurred_at >= ${since} AND JSONType(payload, 'menu') = 'Array'
      GROUP BY tool
      ORDER BY tool ASC
      LIMIT ${raw(String(TELEMETRY_DECLARED_TOOLS_LIMIT))}`,
  );
  return rows.map((row) => ({
    name: row.name,
    lastDeclaredAt: fromChDateTime(row.last),
    modelCalls: Number(row.modelCalls),
  }));
}

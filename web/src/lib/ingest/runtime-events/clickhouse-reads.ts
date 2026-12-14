import type { ClickHouseClient } from "@clickhouse/client";
import { and, eq, inArray, lt } from "drizzle-orm";
import type {
  RuntimeEventClientDropGroup,
  RuntimeEventFilters,
  RuntimeEventRow,
  RuntimeEventsDb,
  RuntimeSourceStatus,
} from "@/lib/ingest/runtime-events/queries";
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

/**
 * The reads of `runtime-events/` on ClickHouse, with `telemetry.clickhouse.only` (RTL-2270): Postgres
 * then holds no `trace_events` row. Each gives what its Postgres read in `queries.ts` or
 * `tool-call-stats.ts` gives. The status of a source still comes from `runtime_event_sources`, which
 * stays in Postgres.
 */

const DAY_MS = 86_400_000;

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

/** The SDK's own events of a project in a window: the `where` of each read. */
function runtimeWhere(
  projectId: string,
  filters: Pick<RuntimeEventFilters, "type" | "sourceId" | "since" | "until">,
  more?: ChSql,
): ChSql {
  return all(
    ch`project_id = ${projectId}`,
    raw("ingest_source = 'runtime'"),
    filters.type ? ch`type = ${filters.type}` : undefined,
    filters.sourceId ? ch`source_id = ${filters.sourceId}` : undefined,
    filters.since ? ch`event_time >= ${filters.since}` : undefined,
    filters.until ? ch`event_time < ${filters.until}` : undefined,
    more,
  );
}

/** The status `sourceStatus` gives in SQL, for a source's last sighting. */
function statusOf(lastSeenAt: Date | null, now: Date): RuntimeSourceStatus {
  if (!lastSeenAt) return "unknown";
  if (lastSeenAt.getTime() < now.getTime() - 30 * DAY_MS) return "dormant";
  if (lastSeenAt.getTime() < now.getTime() - 7 * DAY_MS) return "stale";
  return "active";
}

/** The rows with their source's last sighting and status (the left join of the Postgres read). */
async function withSources(
  db: RuntimeEventsDb,
  projectId: string,
  rows: Pick<RuntimeEventRow, (typeof ROW_COLUMNS)[number]>[],
  now: Date,
): Promise<RuntimeEventRow[]> {
  const ids = [...new Set(rows.map((row) => row.sourceId).filter((id): id is string => !!id))];
  const sources =
    ids.length === 0
      ? []
      : await db
          .select({
            sourceId: runtimeEventSources.sourceId,
            lastSeenAt: runtimeEventSources.lastSeenAt,
          })
          .from(runtimeEventSources)
          .where(
            and(
              eq(runtimeEventSources.projectId, projectId),
              inArray(runtimeEventSources.sourceId, ids),
            ),
          );
  const seen = new Map(sources.map((source) => [source.sourceId, source.lastSeenAt]));
  return rows.map((row) => {
    const lastSeenAt = (row.sourceId && seen.get(row.sourceId)) || null;
    return { ...row, sourceStatus: statusOf(lastSeenAt, now), sourceLastSeenAt: lastSeenAt };
  });
}

export async function chListRuntimeEvents(
  client: ClickHouseClient,
  db: RuntimeEventsDb,
  projectId: string,
  filters: RuntimeEventFilters,
  limit: number,
): Promise<RuntimeEventRow[]> {
  const now = filters.now ?? new Date();
  // Without a source filter, the list leaves out the sources not seen for 30 days.
  const dormant = filters.sourceId
    ? []
    : (
        await db
          .select({ sourceId: runtimeEventSources.sourceId })
          .from(runtimeEventSources)
          .where(
            and(
              eq(runtimeEventSources.projectId, projectId),
              lt(runtimeEventSources.lastSeenAt, new Date(now.getTime() - 30 * DAY_MS)),
            ),
          )
      ).map((source) => source.sourceId);
  const rows = await chRows<Record<string, unknown>>(
    client,
    ch`SELECT ${chTraceEventColumns(ROW_COLUMNS)} FROM trace_events FINAL
      WHERE ${runtimeWhere(
        projectId,
        filters,
        dormant.length > 0 ? ch`(source_id IS NULL OR source_id NOT IN ${dormant})` : undefined,
      )}
      ORDER BY event_time DESC, id DESC
      LIMIT ${raw(String(limit))}`,
  );
  return withSources(
    db,
    projectId,
    rows.map((row) => fromChTraceEvent(row, ROW_COLUMNS)),
    now,
  );
}

export async function chCountRuntimeEvents(
  client: ClickHouseClient,
  projectId: string,
  filters: Pick<RuntimeEventFilters, "sourceId" | "since" | "until" | "type">,
): Promise<number> {
  const [row] = await chRows<{ n: number }>(
    client,
    ch`SELECT count() AS n FROM trace_events FINAL WHERE ${runtimeWhere(projectId, filters)}`,
  );
  return Number(row?.n ?? 0);
}

export async function chGetRuntimeEvent(
  client: ClickHouseClient,
  db: RuntimeEventsDb,
  projectId: string,
  identifier: string,
  isUuid: boolean,
): Promise<RuntimeEventRow | null> {
  const rows = await chRows<Record<string, unknown>>(
    client,
    ch`SELECT ${chTraceEventColumns(ROW_COLUMNS)} FROM trace_events FINAL
      WHERE ${runtimeWhere(
        projectId,
        {},
        isUuid
          ? ch`(id = ${identifier} OR event_id = ${identifier})`
          : ch`event_id = ${identifier}`,
      )}
      LIMIT 1`,
  );
  const [row] = await withSources(
    db,
    projectId,
    rows.map((one) => fromChTraceEvent(one, ROW_COLUMNS)),
    new Date(),
  );
  return row ?? null;
}

/** `payload->>'reason'`: a string as is, another value as its JSON text, null when absent. */
const REASON = raw(`multiIf(NOT JSONHas(payload, 'reason'), NULL,
  JSONType(payload, 'reason') = 'Null', NULL,
  JSONType(payload, 'reason') = 'String', JSONExtractString(payload, 'reason'),
  JSONExtractRaw(payload, 'reason'))`);
const DROPPED = raw("sum(toInt64OrZero(JSONExtractRaw(payload, 'dropped_count')))");

export async function chSummarizeClientDrops(
  client: ClickHouseClient,
  projectId: string,
  filters: Omit<RuntimeEventFilters, "now" | "type">,
  limit: number,
): Promise<RuntimeEventClientDropGroup[]> {
  const rows = await chRows<{
    sourceId: string | null;
    reason: string | null;
    droppedCount: number;
    windowCount: number;
    lastDropAt: string;
  }>(
    client,
    ch`SELECT source_id AS sourceId, ${REASON} AS reason, ${DROPPED} AS droppedCount,
        count() AS windowCount, toString(max(event_time)) AS lastDropAt
      FROM trace_events FINAL
      WHERE ${runtimeWhere(projectId, { ...filters, type: "events_dropped" })}
      GROUP BY sourceId, reason
      ORDER BY droppedCount DESC, sourceId ASC, reason ASC
      LIMIT ${raw(String(limit))}`,
  );
  return rows.map((row) => ({
    sourceId: row.sourceId,
    reason: row.reason,
    droppedCount: Number(row.droppedCount),
    windowCount: Number(row.windowCount),
    lastDropAt: fromChDateTime(row.lastDropAt),
  }));
}

export async function chSumClientDrops(
  client: ClickHouseClient,
  projectId: string,
  filters: Omit<RuntimeEventFilters, "now" | "type" | "limit">,
): Promise<number> {
  const [row] = await chRows<{ n: number }>(
    client,
    ch`SELECT ${DROPPED} AS n FROM trace_events FINAL
      WHERE ${runtimeWhere(projectId, { ...filters, type: "events_dropped" })}`,
  );
  return Number(row?.n ?? 0);
}

export async function chRuntimeEventTypes(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
): Promise<string[]> {
  const rows = await chRows<{ type: string }>(
    client,
    ch`SELECT DISTINCT type FROM trace_events FINAL
      WHERE ${runtimeWhere(projectId, { since })} ORDER BY type`,
  );
  return rows.map((row) => row.type);
}

const TOOL_CALL = raw("type IN ('invoke_end', 'invoke_error') AND tool_id IS NOT NULL");

export async function chListToolCallStats(
  client: ClickHouseClient,
  projectId: string,
  filters: ToolCallStatsFilters,
  limit: number,
): Promise<ToolCallStat[]> {
  // `percentile_cont` is the inclusive linear quantile; both leave out the calls with no duration.
  const rows = await chRows<{
    toolId: string;
    calls: number;
    errors: number;
    p50Ms: number | null;
    p95Ms: number | null;
    sdkCalls: number;
    otlpCalls: number;
  }>(
    client,
    ch`SELECT assumeNotNull(tool_id) AS toolId, count() AS calls,
        countIf(type = 'invoke_error') AS errors,
        quantileExactInclusive(0.5)(took_ms) AS p50Ms,
        quantileExactInclusive(0.95)(took_ms) AS p95Ms,
        countIf(ingest_source = 'runtime') AS sdkCalls,
        countIf(ingest_source IS NULL OR ingest_source != 'runtime') AS otlpCalls
      FROM trace_events FINAL
      WHERE ${all(
        ch`project_id = ${projectId}`,
        TOOL_CALL,
        filters.toolId ? ch`tool_id = ${filters.toolId}` : undefined,
        ch`event_time >= ${filters.since}`,
        ch`event_time < ${filters.until}`,
      )}
      GROUP BY toolId
      ORDER BY calls DESC, toolId ASC
      LIMIT ${raw(String(limit))}`,
  );
  return rows.map((row) => ({
    toolId: row.toolId,
    calls: Number(row.calls),
    errors: Number(row.errors),
    p50Ms: row.p50Ms === null ? null : Math.round(Number(row.p50Ms)),
    p95Ms: row.p95Ms === null ? null : Math.round(Number(row.p95Ms)),
    sdkCalls: Number(row.sdkCalls),
    otlpCalls: Number(row.otlpCalls),
  }));
}

export async function chCountRuntimeEventsByTypeAndSubject(
  client: ClickHouseClient,
  projectId: string,
  filters: RuntimeEventCountFilters,
  limit: number,
): Promise<RuntimeEventCount[]> {
  const rows = await chRows<{ type: string; subject: string | null; count: number }>(
    client,
    ch`SELECT type, coalesce(tool_id, skill_id, server) AS subject, count() AS count
      FROM trace_events FINAL
      WHERE ${runtimeWhere(projectId, filters)}
      GROUP BY type, subject
      ORDER BY count DESC, type ASC, subject ASC NULLS FIRST
      LIMIT ${raw(String(limit))}`,
  );
  return rows.map((row) => ({ type: row.type, subject: row.subject, count: Number(row.count) }));
}

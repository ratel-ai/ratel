import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import {
  chCountRuntimeEventsByTypeAndSubject,
  chListToolCallStats,
} from "@/lib/ingest/runtime-events/clickhouse-reads";
import type { RuntimeEventsDb } from "@/lib/ingest/runtime-events/queries";
import { traceEvents } from "@/lib/ingest/trace-events/schema";
import { onlyReadClient } from "@/lib/platform/clickhouse/only";
import { getDb } from "@/lib/platform/db/client";

/**
 * Tool figures from `trace_events` (RP-1805). `list_invoked_tools` and `get_cost_by_tool` read
 * `event_metrics`, which only the OTLP paths write, so a project that sends only SDK events got
 * no tool rows. Every finished tool call is an `invoke_end` or `invoke_error` row here, from the
 * SDK (`ingest_source = 'runtime'`) or derived from an OTel tool span. Ingest drops an OTel tool
 * row that duplicates an SDK invoke (`otlp/runtime-duplicates.ts`), so the two never double-count.
 */

/** An exact window: `since` inclusive, `until` exclusive, on the event time. */
export interface ExactWindow {
  since: Date;
  until: Date;
}

export interface ToolCallStatsFilters extends ExactWindow {
  toolId?: string;
  limit?: number;
}

export interface ToolCallStat {
  toolId: string;
  calls: number;
  errors: number;
  /** Duration percentiles in whole ms over the calls that report one; null when none does. */
  p50Ms: number | null;
  p95Ms: number | null;
  /** Calls the SDK sent, and calls derived from OTel tool spans. */
  sdkCalls: number;
  otlpCalls: number;
}

export interface RuntimeEventCountFilters extends ExactWindow {
  type?: string;
  sourceId?: string;
  limit?: number;
}

export interface RuntimeEventCount {
  type: string;
  /** The tool, skill or server the event is about; null when it names none. Never a search query. */
  subject: string | null;
  count: number;
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const TOOL_CALL_TYPES = ["invoke_end", "invoke_error"];
const eventTime = sql`coalesce(${traceEvents.occurredAt}, ${traceEvents.receivedAt})`;

/** Per tool: calls, errors and the p50/p95 duration, most-called first. */
export async function listToolCallStats(
  projectId: string,
  filters: ToolCallStatsFilters,
  db: RuntimeEventsDb = getDb(),
): Promise<ToolCallStat[]> {
  // ClickHouse is the only store of the events (`telemetry.clickhouse.only`).
  const client = await onlyReadClient();
  if (client) return chListToolCallStats(client, projectId, filters, pageSize(filters.limit));
  const calls = sql<number>`count(*)::int`;
  const rows = await db
    .select({
      toolId: sql<string>`${traceEvents.toolId}`,
      calls,
      errors: sql<number>`(count(*) filter (where ${traceEvents.type} = 'invoke_error'))::int`,
      p50Ms: sql<number | null>`percentile_cont(0.5) within group (order by ${traceEvents.tookMs})`,
      p95Ms: sql<
        number | null
      >`percentile_cont(0.95) within group (order by ${traceEvents.tookMs})`,
      sdkCalls: sql<number>`(count(*) filter (where ${traceEvents.ingestSource} = 'runtime'))::int`,
      otlpCalls: sql<number>`(count(*) filter (where ${traceEvents.ingestSource} is distinct from 'runtime'))::int`,
    })
    .from(traceEvents)
    .where(
      and(
        eq(traceEvents.projectId, projectId),
        inArray(traceEvents.type, TOOL_CALL_TYPES),
        sql`${traceEvents.toolId} is not null`,
        filters.toolId ? eq(traceEvents.toolId, filters.toolId) : undefined,
        gte(eventTime, filters.since),
        lt(eventTime, filters.until),
      ),
    )
    .groupBy(traceEvents.toolId)
    .orderBy(desc(calls), asc(traceEvents.toolId))
    .limit(pageSize(filters.limit));
  return rows.map((stat) => ({
    ...stat,
    p50Ms: wholeMs(stat.p50Ms),
    p95Ms: wholeMs(stat.p95Ms),
  }));
}

/** SDK events per type and subject over an exact window, the largest groups first. */
export async function countRuntimeEventsByTypeAndSubject(
  projectId: string,
  filters: RuntimeEventCountFilters,
  db: RuntimeEventsDb = getDb(),
): Promise<RuntimeEventCount[]> {
  const client = await onlyReadClient();
  if (client)
    return chCountRuntimeEventsByTypeAndSubject(
      client,
      projectId,
      filters,
      pageSize(filters.limit),
    );
  const subject = sql<
    string | null
  >`coalesce(${traceEvents.toolId}, ${traceEvents.skillId}, ${traceEvents.server})`;
  const count = sql<number>`count(*)::int`;
  return db
    .select({ type: traceEvents.type, subject, count })
    .from(traceEvents)
    .where(
      and(
        eq(traceEvents.projectId, projectId),
        eq(traceEvents.ingestSource, "runtime"),
        filters.type ? eq(traceEvents.type, filters.type) : undefined,
        filters.sourceId ? eq(traceEvents.sourceId, filters.sourceId) : undefined,
        gte(eventTime, filters.since),
        lt(eventTime, filters.until),
      ),
    )
    .groupBy(traceEvents.type, subject)
    .orderBy(desc(count), asc(traceEvents.type), sql`${subject} asc nulls first`)
    .limit(pageSize(filters.limit));
}

function wholeMs(value: number | string | null): number | null {
  return value === null ? null : Math.round(Number(value));
}

function pageSize(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
}

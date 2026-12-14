import { and, asc, desc, eq, gte, lt, sql } from "drizzle-orm";
import {
  chCountRuntimeEvents,
  chGetRuntimeEvent,
  chListRuntimeEvents,
  chRuntimeEventTypes,
  chSumClientDrops,
  chSummarizeClientDrops,
} from "@/lib/ingest/runtime-events/clickhouse-reads";
import { runtimeEventSources } from "@/lib/ingest/runtime-events/schema";
import { traceEventRejects } from "@/lib/ingest/trace-events/schema";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";

export type RuntimeEventsDb = Pick<ReturnType<typeof getDb>, "select">;
export type RuntimeSourceStatus = "active" | "stale" | "dormant" | "unknown";

export interface RuntimeEventFilters {
  type?: string;
  sourceId?: string;
  since?: Date;
  until?: Date;
  now?: Date;
  limit?: number;
}

export interface RuntimeEventRow {
  id: string;
  eventId: string | null;
  type: string;
  sourceId: string | null;
  sourceStatus: RuntimeSourceStatus;
  sourceLastSeenAt: Date | null;
  occurredAt: Date | null;
  receivedAt: Date;
  invocationId: string | null;
  traceId: string | null;
  spanId: string | null;
  toolId: string | null;
  skillId: string | null;
  query: string | null;
  origin: string | null;
  tookMs: number | null;
  errorMessage: string | null;
  topK: number | null;
  hitCount: number | null;
  server: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: string | null;
  payload: Record<string, unknown>;
}

export interface RuntimeEventRejectRow {
  id: string;
  eventId: string | null;
  type: string | null;
  reason: string;
  sizeBytes: number;
  sourceId: string | null;
  receivedAt: Date;
}

/** One source+reason bucket of SDK-reported `events_dropped` markers. */
export interface RuntimeEventClientDropGroup {
  sourceId: string | null;
  reason: string | null;
  droppedCount: number;
  windowCount: number;
  lastDropAt: Date;
}

export interface RuntimeEventFacets {
  types: string[];
  sources: Array<{
    sourceId: string;
    status: Exclude<RuntimeSourceStatus, "unknown">;
    lastSeenAt: Date;
  }>;
}

const DAY_MS = 86_400_000;
/** Rows a list read returns unless asked for fewer; pages that show a full list say so. */
export const RUNTIME_EVENTS_PAGE_SIZE = 100;
const DEFAULT_LIMIT = RUNTIME_EVENTS_PAGE_SIZE;
const MAX_LIMIT = 500;
const MAX_FACET_SOURCES = 500;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listRuntimeEvents(
  projectId: string,
  filters: RuntimeEventFilters = {},
  db: RuntimeEventsDb = getDb(),
): Promise<RuntimeEventRow[]> {
  const client = await telemetryReadClient();
  return chListRuntimeEvents(client, db, projectId, filters, pageSize(filters.limit));
}

/**
 * How many runtime events arrived in a window: the "received" number on
 * Settings > Developer, counting every row the list can show (the SDK's own
 * `events_dropped` reports included, since they arrived too). Uncapped,
 * unlike the 100-row list.
 */
export async function countRuntimeEvents(
  projectId: string,
  filters: Omit<RuntimeEventFilters, "now" | "limit" | "type"> = {},
  // Unused: the callers still pass their database handle.
  _db?: RuntimeEventsDb,
): Promise<number> {
  return chCountRuntimeEvents(await telemetryReadClient(), projectId, filters);
}

export async function getRuntimeEvent(
  projectId: string,
  identifier: string,
  db: RuntimeEventsDb = getDb(),
): Promise<RuntimeEventRow | null> {
  const client = await telemetryReadClient();
  return chGetRuntimeEvent(client, db, projectId, identifier, UUID_PATTERN.test(identifier));
}

export async function listRuntimeEventRejects(
  projectId: string,
  filters: Omit<RuntimeEventFilters, "now"> = {},
  db: RuntimeEventsDb = getDb(),
): Promise<RuntimeEventRejectRow[]> {
  return db
    .select({
      id: traceEventRejects.id,
      eventId: traceEventRejects.eventId,
      type: traceEventRejects.type,
      reason: traceEventRejects.reason,
      sizeBytes: traceEventRejects.sizeBytes,
      sourceId: traceEventRejects.sourceId,
      receivedAt: traceEventRejects.receivedAt,
    })
    .from(traceEventRejects)
    .where(runtimeEventRejectWhere(projectId, filters))
    .orderBy(desc(traceEventRejects.receivedAt), desc(traceEventRejects.id))
    .limit(pageSize(filters.limit));
}

export async function countRuntimeEventRejects(
  projectId: string,
  filters: Omit<RuntimeEventFilters, "now" | "limit"> = {},
  db: RuntimeEventsDb = getDb(),
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(traceEventRejects)
    .where(runtimeEventRejectWhere(projectId, filters));
  return row?.count ?? 0;
}

/** Aggregate the SDK's typed `events_dropped` markers (client-side load
 * shedding between flushes) so the Dropped tab can surface losses that never
 * reached the server as individual events. */
export async function summarizeRuntimeEventClientDrops(
  projectId: string,
  filters: Omit<RuntimeEventFilters, "now" | "type"> = {},
  // Unused: the callers still pass their database handle.
  _db?: RuntimeEventsDb,
): Promise<RuntimeEventClientDropGroup[]> {
  const client = await telemetryReadClient();
  return chSummarizeClientDrops(client, projectId, filters, pageSize(filters.limit));
}

/**
 * How many events the SDK reported dropping in a window, in total: the
 * "Dropped" number on Settings > Developer. One uncapped sum over the
 * `events_dropped` reports, where the grouped summary above returns a page of
 * groups for the list.
 */
export async function sumRuntimeEventClientDrops(
  projectId: string,
  filters: Omit<RuntimeEventFilters, "now" | "type" | "limit"> = {},
  // Unused: the callers still pass their database handle.
  _db?: RuntimeEventsDb,
): Promise<number> {
  return chSumClientDrops(await telemetryReadClient(), projectId, filters);
}

export async function listRuntimeEventFacets(
  projectId: string,
  options: { now?: Date } = {},
  db: RuntimeEventsDb = getDb(),
): Promise<RuntimeEventFacets> {
  const now = options.now ?? new Date();
  const typeCutoff = new Date(now.getTime() - 30 * DAY_MS);
  const status = sourceStatus(now);
  const client = await telemetryReadClient();
  const [types, sources] = await Promise.all([
    chRuntimeEventTypes(client, projectId, typeCutoff),
    db
      .select({
        sourceId: runtimeEventSources.sourceId,
        status,
        lastSeenAt: runtimeEventSources.lastSeenAt,
      })
      .from(runtimeEventSources)
      .where(eq(runtimeEventSources.projectId, projectId))
      .orderBy(desc(runtimeEventSources.lastSeenAt), asc(runtimeEventSources.sourceId))
      .limit(MAX_FACET_SOURCES),
  ]);
  return {
    types,
    sources: sources as RuntimeEventFacets["sources"],
  };
}

function sourceStatus(now: Date) {
  const staleCutoff = new Date(now.getTime() - 7 * DAY_MS);
  const dormantCutoff = new Date(now.getTime() - 30 * DAY_MS);
  return sql<RuntimeSourceStatus>`case
    when ${runtimeEventSources.lastSeenAt} is null then 'unknown'
    when ${runtimeEventSources.lastSeenAt} < ${dormantCutoff} then 'dormant'
    when ${runtimeEventSources.lastSeenAt} < ${staleCutoff} then 'stale'
    else 'active'
  end`;
}

function runtimeEventRejectWhere(projectId: string, filters: Omit<RuntimeEventFilters, "now">) {
  return and(
    eq(traceEventRejects.projectId, projectId),
    filters.type ? eq(traceEventRejects.type, filters.type) : undefined,
    filters.sourceId ? eq(traceEventRejects.sourceId, filters.sourceId) : undefined,
    filters.since ? gte(traceEventRejects.receivedAt, filters.since) : undefined,
    filters.until ? lt(traceEventRejects.receivedAt, filters.until) : undefined,
  );
}

function pageSize(limit: number | undefined): number {
  if (!Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit as number)));
}

import { deterministicEventId } from "@/lib/ingest/trace-events/parse";
import type { NewTraceEvent } from "@/lib/ingest/trace-events/schema";
import { type BuiltRow, chTimeOf, numericText, pgJsonText } from "@/lib/platform/clickhouse/only";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/upkeep";
import type { OnlyWriter } from "@/lib/platform/clickhouse/write";
import { RUNTIME_EVENT_RETENTION_DAYS } from "./maintenance";

/**
 * The ClickHouse tables of the trace events (ADR-0025, migrations 0007 and 0013), their only store:
 * - `trace_events`: every event, its payload as JSON text;
 * - `trace_event_hits`: the hits of a search, with their event's time;
 * - `tool_calls`: the events of type `invoke_end` and `invoke_error` that name a tool.
 * A write site builds the rows (`buildTraceEventRow`, `buildTraceEventHitRows`, `buildToolCallRow`)
 * and writes them with `writeClickHouseRows` (`clickhouse-only.ts`).
 */

export const TOOL_CALL_TYPES = ["invoke_end", "invoke_error"] as const;
/** The event types that have hits (`parse.ts`): a `gateway_search` holds a count only. */
export const HIT_TYPES = ["search", "skill_search"] as const;

/** The writer of `tool_calls`, by event id. */
export const toolCallsReader: OnlyWriter = { table: "tool_calls", keyExpr: "id" };

/** The writer of `trace_events`, by event id. */
export const traceEventsReader: OnlyWriter = { table: "trace_events", keyExpr: "id" };

/** The writer of `trace_event_hits`: a key is the event id, and names all its hits. */
export const traceEventHitsReader: OnlyWriter = {
  table: "trace_event_hits",
  keyExpr: "trace_event_id",
};

// --- the builders ------------------------------------------------------------------------------------

/** A `trace_events` row as the consolidation stores it: its id and project are set. */
export type BuildableTraceEvent = NewTraceEvent & { id: string; projectId: string };
/** A hit of an event, as `trace_event_hits` holds it. `id` is Postgres's own; absent, one is made. */
export type BuildableHit = {
  rank: number;
  targetType: string;
  targetId: string;
  score?: number | null;
  id?: string;
};

const nullable = <T>(value: T | null | undefined): T | null => value ?? null;

/** An event's time, the `coalesce(occurred_at, received_at)` of the readers. */
function eventTime(row: BuildableTraceEvent, receivedAt: Date | string): Date | string {
  return row.occurredAt ?? row.receivedAt ?? receivedAt;
}

/**
 * The `trace_events` row of an event: same columns and text as the Postgres row gave.
 * `receivedAt` stands for the column's `now()` when the row has none.
 */
export function buildTraceEventRow(
  row: BuildableTraceEvent,
  version: number,
  receivedAt: Date | string,
): BuiltRow {
  const received = row.receivedAt ?? receivedAt;
  return {
    project_id: row.projectId,
    id: row.id,
    type: row.type,
    schema_version: nullable(row.schemaVersion),
    session_id: nullable(row.sessionId),
    occurred_at: row.occurredAt ? chTimeOf(row.occurredAt) : null,
    received_at: chTimeOf(received),
    event_time: chTimeOf(row.occurredAt ?? received),
    ingest_source: nullable(row.ingestSource),
    client_event_id: row.clientEventId,
    event_id: nullable(row.eventId),
    source_id: nullable(row.sourceId),
    invocation_id: nullable(row.invocationId),
    trace_id: nullable(row.traceId),
    span_id: nullable(row.spanId),
    turn_id: nullable(row.turnId),
    tool_id: nullable(row.toolId),
    skill_id: nullable(row.skillId),
    query: nullable(row.query),
    origin: nullable(row.origin),
    took_ms: nullable(row.tookMs),
    error_message: nullable(row.errorMessage),
    top_k: nullable(row.topK),
    hit_count: nullable(row.hitCount),
    server: nullable(row.server),
    search_id: nullable(row.searchId),
    correlation_id: nullable(row.correlationId),
    catalog_version: nullable(row.catalogVersion),
    harness: nullable(row.harness),
    environment: nullable(row.environment),
    end_user_id: nullable(row.endUserId),
    input_tokens: nullable(row.inputTokens),
    output_tokens: nullable(row.outputTokens),
    cost_usd: numericText(row.costUsd, 6),
    payload: pgJsonText(row.payload),
    version,
    is_deleted: 0,
    _key: row.id,
  };
}

/**
 * The `trace_event_hits` rows of an event: each with its event's time, receipt and source. A hit
 * without an id gets one made from its event and rank, so a batch tried again writes the same row.
 */
export function buildTraceEventHitRows(
  event: BuildableTraceEvent,
  hits: readonly BuildableHit[],
  version: number,
  receivedAt: Date | string,
): BuiltRow[] {
  const received = event.receivedAt ?? receivedAt;
  return hits.map((hit) => ({
    project_id: event.projectId,
    trace_event_id: event.id,
    rank: hit.rank,
    id: hit.id ?? deterministicEventId(event.projectId, `${event.id}\u0000hit\u0000${hit.rank}`),
    end_user_id: nullable(event.endUserId),
    target_type: hit.targetType,
    target_id: hit.targetId,
    score: nullable(hit.score),
    event_time: chTimeOf(eventTime(event, received)),
    received_at: chTimeOf(received),
    ingest_source: nullable(event.ingestSource),
    version,
    is_deleted: 0,
    _key: event.id,
  }));
}

/** Whether an event is a row of `tool_calls`: a completed invoke that names its tool. */
export function isToolCall(row: { type: string | null; toolId?: string | null }): boolean {
  return (TOOL_CALL_TYPES as readonly (string | null)[]).includes(row.type) && row.toolId != null;
}

/** The `tool_calls` row of an event, or null for none. */
export function buildToolCallRow(
  row: BuildableTraceEvent,
  version: number,
  receivedAt: Date | string,
): BuiltRow | null {
  if (!isToolCall(row)) return null;
  const received = row.receivedAt ?? receivedAt;
  return {
    project_id: row.projectId,
    id: row.id,
    tool: row.toolId,
    status: row.type === "invoke_error" ? "error" : "ok",
    duration_ms: nullable(row.tookMs),
    occurred_at: chTimeOf(eventTime(row, received)),
    received_at: chTimeOf(received),
    source: row.ingestSource === "runtime" ? "sdk" : "otlp",
    trace_id: nullable(row.traceId),
    span_id: nullable(row.spanId),
    mcp_server: nullable(row.server),
    session_id: nullable(row.sessionId),
    end_user_id: nullable(row.endUserId),
    environment: nullable(row.environment),
    error_message: nullable(row.errorMessage),
    version,
    is_deleted: 0,
    _key: row.id,
  };
}

// Only the SDK's own events expire, after `RUNTIME_EVENT_RETENTION_DAYS`.
registerTelemetryTable({
  table: "tool_calls",
  retention: {
    column: "received_at",
    days: () => RUNTIME_EVENT_RETENTION_DAYS,
    where: "source = 'sdk'",
  },
});

registerTelemetryTable({
  table: "trace_events",
  retention: {
    column: "received_at",
    days: () => RUNTIME_EVENT_RETENTION_DAYS,
    where: "ingest_source = 'runtime'",
  },
});

registerTelemetryTable({
  table: "trace_event_hits",
  retention: {
    column: "received_at",
    days: () => RUNTIME_EVENT_RETENTION_DAYS,
    where: "ingest_source = 'runtime'",
  },
});

import type { ClickHouseClient } from "@clickhouse/client";
import { sql } from "drizzle-orm";
import { chPayloadText } from "@/lib/ingest/trace-events/clickhouse-read";
import { analyzedTraceCondition } from "@/lib/platform/analysis-filter";
import {
  type ChSql,
  ch,
  chRows,
  fromChDateTime,
  fromChDateTimeOrNull,
  param,
  raw,
} from "@/lib/platform/clickhouse/read-sql";
import { selectRows } from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import { AGENT_RUN_EVENT_TYPE, TURN_EVENT_TYPES } from "../constants";
import type { TurnEventHit } from "../types";
import type { TurnEventPageRow } from "./queries";
import type { SdkCall } from "./run-traces";

/**
 * The ledger's reads of trace events on ClickHouse, their only store (RTL-2271): Postgres holds
 * no `trace_events` row. The ledger itself (`trace_turns`, `trace_turn_steps`, the build cursor)
 * stays in Postgres. The readers are `queries.ts`, `closed-turns.ts`, `sources.ts` and
 * `clickhouse-write.ts`.
 *
 * A cursor or a horizon is Postgres text (`received_at::text`, with its microseconds and its zone);
 * ClickHouse reads it with `parseDateTime64BestEffort`, so no microsecond is lost on the way. A
 * page row's `receivedAtRaw` is ClickHouse's own time text with `+00`, which Postgres reads back
 * as the same instant.
 */

type Db = ReturnType<typeof getDb>;

/** A Postgres time text, or a Date, as a ClickHouse time. */
export function chTimeParam(at: Date | string): ChSql {
  // A horizon of Postgres can be `-infinity` (a writer whose start this role cannot see): before
  // every row. ClickHouse has no such time.
  if (at === "-infinity") return ch`toDateTime64(0, 6, 'UTC')`;
  return typeof at === "string"
    ? ch`parseDateTime64BestEffort(${param(at, "String")}, 6, 'UTC')`
    : ch`${at}`;
}

const TURN_TYPES = raw(`type IN (${TURN_EVENT_TYPES.map((type) => `'${type}'`).join(", ")})`);

type ChPageRow = Omit<TurnEventPageRow, "receivedAt" | "occurredAt" | "analysisSkipped"> & {
  receivedAt: string;
  occurredAt: string | null;
};

const PAGE_COLUMNS = ch`id, type, session_id AS sessionId, source_id AS sourceId,
  ingest_source AS ingestSource, toString(occurred_at) AS occurredAt,
  toString(received_at) AS receivedAt, concat(toString(received_at), '+00') AS receivedAtRaw,
  ${chPayloadText("turn_id")} AS turnId, invocation_id AS invocationId, trace_id AS traceId,
  tool_id AS toolId, skill_id AS skillId, query, top_k AS topK, hit_count AS hitCount,
  took_ms AS tookMs, end_user_id AS endUserId,
  ifNull(${chPayloadText("root_tool")} = 'true', false) AS rootTool,
  (type = ${AGENT_RUN_EVENT_TYPE} AND error_message IS NOT NULL) AS failed,
  if(type = ${AGENT_RUN_EVENT_TYPE}, ${chPayloadText("agent")}, NULL) AS agent`;

/**
 * The turn events of a project received in `(after, before)`, oldest first by
 * `(received_at, event time, id)`, at most `limit`; or, with `at`, all of that one receipt time.
 */
export async function chTurnEvents(
  client: ClickHouseClient,
  db: Db,
  projectId: string,
  range: { after: Date | string; before: string; limit: number } | { at: string },
): Promise<TurnEventPageRow[]> {
  const where =
    "at" in range
      ? ch`received_at = ${chTimeParam(range.at)}`
      : ch`received_at > ${chTimeParam(range.after)} AND received_at < ${chTimeParam(range.before)}`;
  const rows = await chRows<ChPageRow>(
    client,
    ch`SELECT ${PAGE_COLUMNS} FROM trace_events FINAL
      WHERE project_id = ${projectId} AND ${TURN_TYPES} AND ${where}
      ORDER BY received_at, event_time, id
      ${"at" in range ? raw("") : raw(`LIMIT ${Math.floor(range.limit)}`)}`,
  );
  const skipped = await notAnalyzedTraces(
    db,
    projectId,
    rows.flatMap((row) => row.traceId ?? []),
  );
  return rows.map((row) => ({
    ...row,
    occurredAt: fromChDateTimeOrNull(row.occurredAt),
    receivedAt: fromChDateTime(row.receivedAt),
    topK: row.topK === null ? null : Number(row.topK),
    hitCount: row.hitCount === null ? null : Number(row.hitCount),
    tookMs: row.tookMs === null ? null : Number(row.tookMs),
    rootTool: Boolean(row.rootTool),
    failed: Boolean(row.failed),
    analysisSkipped: row.traceId !== null && skipped.has(row.traceId),
  }));
}

/**
 * The traces of these that the edition stored without analyzing them: its condition
 * (`analyzedTraceCondition`) is Postgres SQL on a trace id, so it runs on the page's trace ids.
 */
async function notAnalyzedTraces(
  db: Db,
  projectId: string,
  traceIds: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(traceIds)];
  if (unique.length === 0) return new Set();
  const condition = await analyzedTraceCondition(projectId, sql`v.trace_id`);
  if (!condition) return new Set();
  const rows = await selectRows<{ trace_id: string }>(
    db,
    sql`select v.trace_id from jsonb_array_elements_text(${JSON.stringify(unique)}::jsonb)
      as v (trace_id) where not (${condition})`,
  );
  return new Set(rows.map((row) => row.trace_id));
}

/** The newest `received_at` of the project's turn events from `from` on, as Postgres reads it. */
export async function chNewestReceivedFrom(
  client: ClickHouseClient,
  projectId: string,
  from: string,
): Promise<string | null> {
  const [row] = await chRows<{ at: string | null }>(
    client,
    ch`SELECT if(count() = 0, NULL, concat(toString(max(received_at)), '+00')) AS at
      FROM trace_events FINAL
      WHERE project_id = ${projectId} AND ${TURN_TYPES} AND received_at >= ${chTimeParam(from)}`,
  );
  return row?.at ?? null;
}

/** Ranked hits of these search events, keyed by event id, rank ascending. */
export async function chTurnEventHits(
  client: ClickHouseClient,
  eventIds: readonly string[],
): Promise<Map<string, TurnEventHit[]>> {
  const out = new Map<string, TurnEventHit[]>();
  if (eventIds.length === 0) return out;
  const rows = await chRows<{
    traceEventId: string;
    rank: number;
    targetType: string;
    targetId: string;
    score: number | null;
  }>(
    client,
    ch`SELECT trace_event_id AS traceEventId, rank, target_type AS targetType,
        target_id AS targetId, score
      FROM trace_event_hits FINAL
      WHERE trace_event_id IN ${[...new Set(eventIds)]}
      ORDER BY trace_event_id, rank`,
  );
  for (const row of rows) {
    const list = out.get(row.traceEventId) ?? [];
    list.push({
      rank: Number(row.rank),
      targetType: row.targetType,
      targetId: row.targetId,
      score: row.score,
    } as TurnEventHit);
    out.set(row.traceEventId, list);
  }
  return out;
}

/**
 * The SDK's calls (the runtime lane's turn events) of these traces, and those of these sessions
 * that carry no trace id, in a range of event time.
 */
export async function chSdkCalls(
  client: ClickHouseClient,
  projectId: string,
  of: { traceIds: readonly string[]; sessionIds: readonly string[]; from: Date; to: Date },
): Promise<SdkCall[]> {
  if (of.traceIds.length === 0) return [];
  const rows = await chRows<{ sessionId: string | null; traceId: string | null; at: string }>(
    client,
    ch`SELECT session_id AS sessionId, trace_id AS traceId, toString(event_time) AS at
      FROM trace_events FINAL
      WHERE project_id = ${projectId} AND ${TURN_TYPES}
        AND ifNull(ingest_source, 'runtime') != 'otlp'
        AND event_time >= ${of.from} AND event_time <= ${of.to}
        AND (trace_id IN ${[...of.traceIds]}
          OR (trace_id IS NULL AND session_id IN ${[...of.sessionIds]}))`,
  );
  return rows.map((row) => ({ ...row, at: fromChDateTime(row.at).getTime() }));
}

/** Turn events received after `since`, counted up to `cap`. */
export async function chCountUnbuilt(
  client: ClickHouseClient,
  projectId: string,
  since: Date | string,
  cap: number,
): Promise<number> {
  const [row] = await chRows<{ n: number }>(
    client,
    ch`SELECT count() AS n FROM (
        SELECT 1 FROM trace_events FINAL
        WHERE project_id = ${projectId} AND ${TURN_TYPES} AND received_at > ${chTimeParam(since)}
        LIMIT ${raw(String(Math.floor(cap)))})`,
  );
  return Number(row?.n ?? 0);
}

/**
 * Of these projects, the ones with a turn event received after `after` (each its own cursor, a
 * Postgres time text, or the seed window's start).
 */
export async function chProjectsWithUnbuilt(
  client: ClickHouseClient,
  after: ReadonlyMap<string, string>,
): Promise<Set<string>> {
  if (after.size === 0) return new Set();
  const projects = [...after.keys()];
  const floors = projects.map((id) => after.get(id) as string);
  const rows = await chRows<{ projectId: string }>(
    client,
    ch`SELECT DISTINCT project_id AS projectId FROM trace_events FINAL
      WHERE project_id IN ${projects} AND ${TURN_TYPES}
        AND received_at > parseDateTime64BestEffort(
          ${floors}[indexOf(${projects}, project_id)], 6, 'UTC')`,
  );
  return new Set(rows.map((row) => row.projectId));
}

/** Whether the project has an event of this type received since `since`. */
export async function chHasEventsSince(
  client: ClickHouseClient,
  projectId: string,
  type: string,
  since: Date,
): Promise<boolean> {
  const rows = await chRows<{ one: number }>(
    client,
    ch`SELECT 1 AS one FROM trace_events FINAL
      WHERE project_id = ${projectId} AND type = ${type} AND received_at >= ${since} LIMIT 1`,
  );
  return rows.length > 0;
}

/** The trace of each of these events that has one. */
export async function chTracesOfEvents(
  client: ClickHouseClient,
  projectId: string,
  eventIds: readonly string[],
): Promise<Map<string, string>> {
  if (eventIds.length === 0) return new Map();
  const rows = await chRows<{ id: string; traceId: string }>(
    client,
    ch`SELECT id, assumeNotNull(trace_id) AS traceId FROM trace_events FINAL
      WHERE project_id = ${projectId} AND id IN ${[...new Set(eventIds)]} AND trace_id IS NOT NULL`,
  );
  return new Map(rows.map((row) => [row.id, row.traceId]));
}

/** The events of these traces, with their time (`coalesce(occurred_at, received_at)`). */
export async function chEventsOfTraces(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
): Promise<{ id: string; traceId: string; eventTime: string }[]> {
  if (traceIds.length === 0) return [];
  return chRows(
    client,
    ch`SELECT id, assumeNotNull(trace_id) AS traceId, toString(event_time) AS eventTime
      FROM trace_events FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...new Set(traceIds)]}`,
  );
}

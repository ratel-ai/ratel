import type { ClickHouseClient } from "@clickhouse/client";
import { and, eq, gte, isNotNull, lt, or, type SQL, sql } from "drizzle-orm";
import { GEN_AI } from "@/lib/ingest/otlp/constants";
import { EMITTER_COST_KEYS } from "@/lib/ingest/otlp/emitter-cost";
import { callTime } from "@/lib/ingest/otlp/reconstruct";
import { eventMetrics, events } from "@/lib/ingest/otlp/schema";
import { writeVersion } from "@/lib/platform/clickhouse/only";
import { type ChSql, ch, chRows, raw, SENDS_PROGRESS } from "@/lib/platform/clickhouse/read-sql";
import type { getDb } from "@/lib/platform/db/client";
import {
  addDays,
  type DayRange,
  isIndexed,
  startedOnOneOf,
  startOf,
} from "@/lib/synthesis/traces/clickhouse/day-range";
import type { SeenDays } from "@/lib/synthesis/traces/clickhouse-stage";

/**
 * The stored model calls that a re-price reads (`reprice.ts`), one project at a time.
 *
 * `spans` is sorted by project, day, trace and span. So a run first lists the days that hold a
 * call to price, then reads them in that order, {@link BATCH} calls at a time: each part of the
 * table is read a fixed number of times, however many calls it holds. (A trace that has calls on
 * more than one day is read once for each of them.) The events are read by day
 * and trace too, because the spans they came from are then next to each other.
 */

export interface PricedRow {
  id: string;
  projectId: string;
  /** When the call happened, for its price ({@link callTime}). */
  at: Date;
  /** The call's trace and span: a span's own, or the anchor span of an event. */
  traceId?: string | null;
  spanId?: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  written: string | null;
  /** What the call's span holds under each emitter cost key (AOBS-3), in priority order; nulls when it sent none or the span is gone. */
  emitterCosts: (string | null)[] | null;
  costUsd: string | null;
  /** An event's `event_metrics` cost (the event's own cost when it has no metric row). Absent for spans. */
  metricCostUsd?: string | null;
}

/** A model call of `spans`, with the days its trace has spans on. */
export type SpanCall = PricedRow & { traceId: string; spanId: string; days: SeenDays };

type ReadDb = Pick<ReturnType<typeof getDb>, "select">;
type DayCount = { day: string; calls: number };
/** Days that are read at once. `on` are those that hold a call. */
type CallDays = DayRange & { on: string[] };

/** The calls read at once. A page that is written is a part of a batch. */
const BATCH = 20_000;
/** The events that wait for one read of the whole project, about ({@link straysOf}). */
const STRAYS = 50_000;
const CACHE_WRITE_KEY = GEN_AI.usageCacheCreation;
/** The keys a price reads off a span, as ClickHouse's `spans` holds them (`->>` of the Map). */
const CH_WRITTEN = raw(
  `if(mapContains(attributes, '${CACHE_WRITE_KEY}'), attributes['${CACHE_WRITE_KEY}'], NULL)`,
);
const CH_EMITTER_COSTS = raw(
  `[${EMITTER_COST_KEYS.map((key) => `if(mapContains(attributes, '${key}'), attributes['${key}'], NULL)`).join(", ")}]`,
);
/** The UTC day of a span. `toDate` of the sorting key ends in 2149, before some broken clocks. */
const CH_DAY = raw("toString(toDate32(started_at))");
/** Ingest prices a call only when it reported input or output tokens. */
const CH_PRICEABLE = ch`model IS NOT NULL AND (input_tokens IS NOT NULL OR output_tokens IS NOT NULL)`;

/** The calls of `where` in a project's `spans`, in the order of the table, in batches. */
export async function* spanCalls(
  client: ClickHouseClient,
  projectId: string,
  where: ChSql,
  batchSize = BATCH,
): AsyncGenerator<SpanCall[]> {
  const asOf = writeVersion();
  const days = await chRows<DayCount>(
    client,
    ch`SELECT ${CH_DAY} AS day, count() AS calls
      FROM spans
      WHERE project_id = ${projectId} AND ${CH_PRICEABLE} AND ${where}
      GROUP BY day ORDER BY day`,
    SENDS_PROGRESS,
  );
  if (days.length === 0) return;
  const longTraces = await tracesOverDays(client, projectId, where);
  for (const range of rangesOf(days, batchSize)) {
    let after: SpanPosition | undefined;
    for (;;) {
      const rows = await spanBatch(client, projectId, where, range, after, batchSize);
      if (rows.length > 0)
        yield rows.map(({ day, ...row }) => ({
          ...row,
          days: { on: longTraces.get(row.traceId) ?? [day], asOf },
        }));
      const last = rows.at(-1);
      if (!last || rows.length < batchSize) break;
      after = last;
    }
  }
}

/** The calls of `where` in a project's `events`, by day and trace, in batches. */
export async function* eventCalls(
  client: ClickHouseClient,
  db: ReadDb,
  projectId: string,
  where: SQL | undefined,
  batchSize = BATCH,
): AsyncGenerator<PricedRow[]> {
  const matching = and(eq(events.projectId, projectId), where, hasUsage());
  const day = sql<string>`to_char(${EVENT_TIME} at time zone 'UTC', 'YYYY-MM-DD')`;
  const days = await db
    .select({ day, calls: sql<number>`count(*)`.mapWith(Number) })
    .from(events)
    .where(matching)
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  if (days.length === 0) return;
  let strays: PricedRow[] = [];
  for (const range of rangesOf(days, batchSize)) {
    let after: { trace: string; id: string } | undefined;
    for (;;) {
      const rows = await eventBatch(db, matching, range, after, batchSize);
      const missing = new Set(await readAnchorSpans(client, projectId, rows, range.on));
      if (missing.size < rows.length) yield rows.filter((row) => !missing.has(row));
      strays.push(...missing);
      if (strays.length >= STRAYS) {
        yield* straysOf(client, projectId, strays, batchSize);
        strays = [];
      }
      const last = rows.at(-1);
      if (!last || rows.length < batchSize) break;
      after = { trace: last.traceId ?? "", id: last.id };
    }
  }
  yield* straysOf(client, projectId, strays, batchSize);
}

/**
 * The events whose span did not start on their day: the clock of the span is broken ({@link callTime}),
 * the span was sent again with another start, or it is gone. They are looked for in the whole
 * project, many at once, and a price then reads what was found.
 */
async function* straysOf(
  client: ClickHouseClient,
  projectId: string,
  strays: PricedRow[],
  batchSize: number,
): AsyncGenerator<PricedRow[]> {
  await readAnchorSpans(client, projectId, strays);
  for (let from = 0; from < strays.length; from += batchSize)
    yield strays.slice(from, from + batchSize);
}

/**
 * The days in ranges of at most `batchSize` calls, so that days with few calls share one read. A
 * day with more is a range of its own, as is a day that the index cannot find.
 */
function rangesOf(days: readonly DayCount[], batchSize: number): CallDays[] {
  const ranges: CallDays[] = [];
  let calls = 0;
  for (const next of days) {
    const last = ranges.at(-1);
    const fits = calls + next.calls <= batchSize;
    if (last && fits && isIndexed({ from: last.from, to: next.day })) {
      last.to = next.day;
      last.on.push(next.day);
      calls += next.calls;
    } else {
      ranges.push({ from: next.day, to: next.day, on: [next.day] });
      calls = next.calls;
    }
  }
  return ranges;
}

/**
 * The traces of a project that have a call of `where` and spans on more than one day, with those
 * days. All other traces are on the day of the call.
 */
async function tracesOverDays(
  client: ClickHouseClient,
  projectId: string,
  where: ChSql,
): Promise<Map<string, string[]>> {
  const rows = await chRows<{ traceId: string; days: string[] }>(
    client,
    ch`SELECT trace_id AS traceId, groupUniqArray(${CH_DAY}) AS days
      FROM spans
      WHERE project_id = ${projectId}
      GROUP BY trace_id
      HAVING length(days) > 1 AND countIf(${CH_PRICEABLE} AND ${where}) > 0
      SETTINGS max_bytes_before_external_group_by = 1000000000`,
    SENDS_PROGRESS,
  );
  return new Map(rows.map(({ traceId, days }) => [traceId, days]));
}

type SpanPosition = { day: string; traceId: string; spanId: string };
type ChSpanCall = Omit<
  SpanCall,
  "at" | "days" | "inputTokens" | "outputTokens" | "cachedTokens"
> & {
  day: string;
  startedMs: string | number;
  receivedMs: string | number;
  inputTokens: string | number | null;
  outputTokens: string | number | null;
  cachedTokens: string | number | null;
};

async function spanBatch(
  client: ClickHouseClient,
  projectId: string,
  where: ChSql,
  range: CallDays,
  after: SpanPosition | undefined,
  batchSize: number,
): Promise<(Omit<SpanCall, "days"> & { day: string })[]> {
  // A day of its own is read in the order of the table: the first two conditions are for its primary
  // index, and the sort is the sorting key, so that the read stops at the limit. It stops there only
  // with the setting: without it, `FINAL` first splits what is left of the day into layers.
  const oneDay = range.from === range.to && isIndexed(range);
  const inTable = oneDay
    ? ch`toDate(started_at) = toDate(${startOf(range.from)}) AND trace_id >= ${after?.traceId ?? ""}`
    : raw("1");
  const position = after
    ? ch`(${CH_DAY}, trace_id, span_id) > (${after.day}, ${after.traceId}, ${after.spanId})`
    : raw("1");
  const order = raw(
    oneDay ? "project_id, toDate(started_at), trace_id, span_id" : "day, trace_id, span_id",
  );
  const rows = await chRows<ChSpanCall>(
    client,
    ch`SELECT id, project_id AS projectId, trace_id AS traceId, span_id AS spanId, model,
        ${CH_DAY} AS day,
        toUnixTimestamp64Milli(started_at) AS startedMs,
        toUnixTimestamp64Milli(received_at) AS receivedMs,
        input_tokens AS inputTokens, output_tokens AS outputTokens, cached_tokens AS cachedTokens,
        ${CH_WRITTEN} AS written, ${CH_EMITTER_COSTS} AS emitterCosts,
        if(cost_usd IS NULL, NULL, toDecimalString(cost_usd, 6)) AS costUsd
      FROM spans FINAL
      WHERE is_deleted = 0 AND project_id = ${projectId} AND ${startedOnOneOf(range.on)}
        AND ${inTable}
        AND ${position} AND ${CH_PRICEABLE} AND ${where}
      ORDER BY ${order}
      LIMIT ${raw(String(batchSize))}
      SETTINGS split_intersecting_parts_ranges_into_layers_final = 0`,
    SENDS_PROGRESS,
  );
  const count = (value: string | number | null) => (value === null ? null : Number(value));
  return rows.map(({ startedMs, receivedMs, ...row }) => ({
    ...row,
    at: callTime(Number(startedMs), new Date(Number(receivedMs))),
    inputTokens: count(row.inputTokens),
    outputTokens: count(row.outputTokens),
    cachedTokens: count(row.cachedTokens),
  }));
}

/** The time of an event: the expression of `events_project_event_time_idx`. */
const EVENT_TIME = sql`coalesce(${events.occurredAt}, ${events.receivedAt})`;
/** The trace of an event in the byte order of ClickHouse; one with no trace comes first. */
const EVENT_TRACE = sql`(coalesce(${events.traceId}, '') collate "C")`;

async function eventBatch(
  db: ReadDb,
  matching: SQL | undefined,
  range: DayRange,
  after: { trace: string; id: string } | undefined,
  batchSize: number,
): Promise<PricedRow[]> {
  // The batch is cut before the join, so the metrics of the other events are not read.
  const batch = db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        matching,
        gte(EVENT_TIME, sql`${startOf(range.from).toISOString()}::timestamptz`),
        lt(EVENT_TIME, sql`${startOf(addDays(range.to, 1)).toISOString()}::timestamptz`),
        after
          ? sql`(${EVENT_TRACE}, ${events.id}) > (${after.trace}, ${after.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(EVENT_TRACE, events.id)
    .limit(batchSize)
    .as("batch");
  const rows = await db
    .select({
      id: events.id,
      projectId: events.projectId,
      occurredAt: events.occurredAt,
      receivedAt: events.receivedAt,
      traceId: events.traceId,
      spanId: events.spanId,
      model: events.model,
      inputTokens: events.inputTokens,
      outputTokens: events.outputTokens,
      cachedTokens: events.cachedTokens,
      costUsd: events.costUsd,
      metricCostUsd: sql<
        string | null
      >`case when ${eventMetrics.eventId} is null then ${events.costUsd} else ${eventMetrics.costUsd} end`,
    })
    .from(batch)
    .innerJoin(events, eq(events.id, batch.id))
    .leftJoin(eventMetrics, eq(eventMetrics.eventId, events.id))
    .orderBy(EVENT_TRACE, events.id);
  return rows.map(({ occurredAt, receivedAt, ...row }) => ({
    ...row,
    at: occurredAt ?? receivedAt,
    // Not `events` columns: ingest read them off the anchor span (`readAnchorSpans`).
    written: null,
    emitterCosts: null,
  }));
}

/** Ingest prices a call only when it reported input or output tokens. */
function hasUsage(): SQL | undefined {
  return and(
    isNotNull(events.model),
    or(isNotNull(events.inputTokens), isNotNull(events.outputTokens)),
  );
}

/**
 * Sets `written` and `emitterCosts` of the events from the spans they came from, and returns the
 * events whose span it did not find. An event has the time of its span, so `days` are the days of
 * the events; without them it reads the whole project.
 */
async function readAnchorSpans(
  client: ClickHouseClient,
  projectId: string,
  rows: readonly PricedRow[],
  days?: readonly string[],
): Promise<PricedRow[]> {
  const anchored = rows.flatMap(({ traceId, spanId }) =>
    traceId && spanId ? [{ traceId, spanId }] : [],
  );
  if (anchored.length === 0) return [];
  const spans = await chRows<{
    traceId: string;
    spanId: string;
    written: string | null;
    emitterCosts: (string | null)[];
  }>(
    client,
    ch`SELECT trace_id AS traceId, span_id AS spanId, ${CH_WRITTEN} AS written,
        ${CH_EMITTER_COSTS} AS emitterCosts
      FROM spans FINAL
      WHERE is_deleted = 0 AND project_id = ${projectId} AND ${days ? startedOnOneOf(days) : raw("1")}
        AND trace_id IN ${[...new Set(anchored.map((row) => row.traceId))]}
        AND span_id IN ${[...new Set(anchored.map((row) => row.spanId))]}`,
    SENDS_PROGRESS,
  );
  const found = new Map(spans.map((span) => [`${span.traceId}:${span.spanId}`, span]));
  return rows.filter((row) => {
    const span = found.get(`${row.traceId}:${row.spanId}`);
    if (span) Object.assign(row, { written: span.written, emitterCosts: span.emitterCosts });
    return !span && row.traceId && row.spanId;
  });
}

import type { AttrMap, AttrValue, DecodedEvent, DecodedSpan } from "../types";

/**
 * `gen_ai` log records joined to their
 * model call. An emitter may send a call's content as log records (the
 * `gen_ai.client.inference.operation.details` event, or the five older
 * per-message events) instead of span events. `/v1/logs` stores them in
 * `otel_logs` (`log-rows.ts`); here they become span events of the span with
 * the same trace and span id, so the readers of span events
 * (`group.ts`, `legacy-content.ts`) read them as if the span carried them.
 */

/** One stored `gen_ai` log record, as `otel_logs` keeps it. */
export interface StoredGenAiLog {
  traceId: string;
  spanId: string;
  eventName: string;
  occurredAt: Date;
  attributes: Record<string, unknown>;
  body: unknown;
}

export interface SpanKey {
  traceId: string;
  spanId: string;
}

/** The times the join reads, both ends included. */
export interface TimeWindow {
  from: Date;
  to: Date;
}

/**
 * How far a log record may be from its span. A record is stamped while its call runs, or with the
 * time the export was received when it carries no time, so a day covers a late export. The tables
 * sort by project and day (ClickHouse `0001_spans.sql`, `0003_logs.sql`): a read with no window
 * reads every day of the project.
 */
export const JOIN_WINDOW_MARGIN_MS = 86_400_000;

/** The last time a ClickHouse `DateTime64` holds (2299-12-31): a later one saturates or throws. */
const LAST_CLICKHOUSE_TIME_MS = Date.UTC(2299, 11, 31, 23, 59, 59, 999);

/**
 * Mutates `spans`: appends each span's stored log records as span events, in
 * time order. A span event the span already carries wins: a log record of the
 * same name is not added.
 */
export function attachGenAiLogEvents(spans: DecodedSpan[], logs: readonly StoredGenAiLog[]): void {
  if (logs.length === 0) return;
  const bySpan = new Map<string, StoredGenAiLog[]>();
  for (const log of logs) {
    const key = spanKeyOf(log);
    bySpan.set(key, [...(bySpan.get(key) ?? []), log]);
  }
  for (const span of spans) {
    const found = bySpan.get(spanKeyOf(span));
    if (!found) continue;
    const own = new Set(span.events.map((event) => event.name));
    const added = [...found]
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
      .filter((log) => !own.has(log.eventName))
      .map(toSpanEvent);
    span.events = [...span.events, ...added];
  }
}

/** The distinct trace and span ids of `items`, without empty ids. */
export function distinctSpanKeys(
  items: Iterable<{ traceId: string | null; spanId: string | null }>,
): SpanKey[] {
  const keys = new Map<string, SpanKey>();
  for (const { traceId, spanId } of items) {
    if (traceId && spanId) keys.set(`${traceId}:${spanId}`, { traceId, spanId });
  }
  return [...keys.values()];
}

/**
 * The window the join reads around `times` (Unix ms): from the first time less the margin to the
 * last one plus the margin, never past what ClickHouse holds. A time out of that range (an
 * exporter's bad timestamp) is skipped. Undefined when no time is valid: the read then covers
 * every day.
 */
export function windowAround(times: Iterable<number>): TimeWindow | undefined {
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const time of times) {
    if (!Number.isFinite(time) || time <= 0 || time > LAST_CLICKHOUSE_TIME_MS) continue;
    first = Math.min(first, time);
    last = Math.max(last, time);
  }
  if (first > last) return undefined;
  return {
    from: new Date(first - JOIN_WINDOW_MARGIN_MS),
    to: new Date(Math.min(last + JOIN_WINDOW_MARGIN_MS, LAST_CLICKHOUSE_TIME_MS)),
  };
}

/**
 * A log record as a span event. A per-message record carries its message in
 * the body (`{ content, tool_calls, id }`, or `{ message, finish_reason }` for
 * `gen_ai.choice`), where a span event carries it in its attributes. A string
 * body is the message content.
 */
function toSpanEvent(log: StoredGenAiLog): DecodedEvent {
  const body = log.body;
  const fromBody: AttrMap =
    typeof body === "string"
      ? { content: body }
      : body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, AttrValue>)
        : {};
  return {
    name: log.eventName,
    timeUnixMs: log.occurredAt.getTime(),
    attributes: { ...(log.attributes as AttrMap), ...fromBody },
  };
}

function spanKeyOf(item: SpanKey): string {
  return `${item.traceId}:${item.spanId}`;
}

import {
  type BuildableTraceEvent,
  buildToolCallRow,
  buildTraceEventRow,
  toolCallsReader,
  traceEventsReader,
} from "@/lib/ingest/trace-events/clickhouse-write";
import { writeVersion } from "@/lib/platform/clickhouse/only";
import { writeClickHouseRows } from "@/lib/platform/clickhouse/write";
import { PROBLEMS_DEMO_SOURCE, type ProblemsDemoEvent, problemsDemoEventId } from "./problems-demo";

/**
 * The session issues demo as `trace_events` rows, and the write that stores
 * them in ClickHouse. Rows go in as an SDK or an OpenTelemetry export would have left them
 * (runtime events with their payload; one-row tool calls and model calls for
 * the OTel lane), received a moment after they happened.
 */

const RECEIVED_LAG_MS = 1_400;

const COLUMNS = [
  "id",
  "project_id",
  "type",
  "schema_version",
  "session_id",
  "occurred_at",
  "received_at",
  "ingest_source",
  "client_event_id",
  "event_id",
  "source_id",
  "invocation_id",
  "tool_id",
  "query",
  "origin",
  "took_ms",
  "error_message",
  "input_tokens",
  "output_tokens",
  "payload",
] as const;

type Column = (typeof COLUMNS)[number];
export type ProblemsDemoRow = Record<Column, string | number | null>;

export function problemsDemoTraceRows(
  projectId: string,
  events: readonly ProblemsDemoEvent[],
): ProblemsDemoRow[] {
  return events.map((event) => {
    const runtime = event.ingestSource === "runtime";
    return {
      id: problemsDemoEventId(projectId, event.key),
      project_id: projectId,
      type: event.type,
      schema_version: runtime ? 2 : 1,
      session_id: event.sessionId,
      occurred_at: new Date(event.at).toISOString(),
      received_at: new Date(event.at + RECEIVED_LAG_MS).toISOString(),
      ingest_source: event.ingestSource,
      client_event_id: `problems-demo:${event.key}`,
      event_id: runtime ? `problems-demo:${event.key}` : null,
      source_id: PROBLEMS_DEMO_SOURCE,
      invocation_id: event.invocationId,
      tool_id: event.toolId,
      query: event.query,
      origin: typeof event.payload.origin === "string" ? event.payload.origin : null,
      took_ms: event.tookMs,
      error_message: event.error,
      input_tokens: event.inputTokens,
      output_tokens: event.outputTokens,
      payload: JSON.stringify(event.payload),
    };
  });
}

const date = (value: string | number | null) => (value === null ? null : new Date(value));
const text = (value: string | number | null) => (value === null ? null : String(value));
const number = (value: string | number | null) => (value === null ? null : Number(value));

/** The demo's rows as the events the ClickHouse builders take. */
export function problemsDemoTraceEvents(
  projectId: string,
  events: readonly ProblemsDemoEvent[],
): BuildableTraceEvent[] {
  return problemsDemoTraceRows(projectId, events).map((row) => ({
    id: String(row.id),
    projectId,
    type: String(row.type),
    schemaVersion: number(row.schema_version),
    sessionId: text(row.session_id),
    occurredAt: date(row.occurred_at),
    receivedAt: date(row.received_at) ?? undefined,
    ingestSource: text(row.ingest_source),
    clientEventId: String(row.client_event_id),
    eventId: text(row.event_id),
    sourceId: text(row.source_id),
    invocationId: text(row.invocation_id),
    toolId: text(row.tool_id),
    query: text(row.query),
    origin: text(row.origin),
    tookMs: number(row.took_ms),
    errorMessage: text(row.error_message),
    inputTokens: number(row.input_tokens),
    outputTokens: number(row.output_tokens),
    payload: JSON.parse(String(row.payload)) as Record<string, unknown>,
  }));
}

/**
 * Store the demo's events under a project in ClickHouse, their only store (ADR-0025), with the
 * tool calls the app derives from them; returns how many events went in. The ids are the same on
 * every run, so a rerun writes the same rows again.
 */
export async function insertProblemsDemo(
  projectId: string,
  events: readonly ProblemsDemoEvent[],
): Promise<number> {
  const rows = problemsDemoTraceEvents(projectId, events);
  const version = writeVersion();
  const receivedAt = new Date();
  await writeClickHouseRows(
    null,
    toolCallsReader,
    projectId,
    rows.flatMap((row) => buildToolCallRow(row, version, receivedAt) ?? []),
  );
  await writeClickHouseRows(
    null,
    traceEventsReader,
    projectId,
    rows.map((row) => buildTraceEventRow(row, version, receivedAt)),
  );
  return rows.length;
}
